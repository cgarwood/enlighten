/**
 * Home Assistant driver, over Home Assistant's WebSocket API.
 *
 * Each included Home Assistant entity becomes one Enlighten entity whose key is its Home
 * Assistant entity id (`light.stage_wash`). How each domain maps to capabilities is in
 * entities.ts; which entities are included is set by the device's include, exclude and label
 * settings (filter.ts).
 *
 * On connect the driver subscribes to `state_changed` first and reads every state second, so
 * no change can fall between the two; a state older than one already seen is ignored. When a
 * label is configured it also reads the entity and label registries and re-reads them when
 * they change.
 */
import {
  DriverError,
  defineDriver,
  type Availability,
  type DeviceConfig,
  type DeviceSecrets,
  type DriverContext,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import { AuthError, HassConnection, HassError, RequestTimeout } from './connection.ts';
import {
  describeEntity,
  domainOf,
  serviceCallFor,
  SUPPORTED_DOMAINS,
  type EntityDescription,
  type HassState,
} from './entities.ts';
import { compileFilter, type EntityFilter } from './filter.ts';
import { manifest } from './manifest.ts';

export interface HomeAssistantTimings {
  /** Sign-in and each request, including service calls. Below the server's 5 s command limit. */
  requestTimeoutMs: number;
  /** Ping after this long without a message from Home Assistant. */
  pingIntervalMs: number;
  /** Wait this long after a registry change before re-reading, to batch bursts of edits. */
  registryDebounceMs: number;
}

const DEFAULT_TIMINGS: HomeAssistantTimings = {
  requestTimeoutMs: 4_000,
  pingIntervalMs: 20_000,
  registryDebounceMs: 1_000,
};

const SUPPORTED = new Set<string>(SUPPORTED_DOMAINS);

interface StateChangedEvent {
  event_type?: string;
  data?: { entity_id?: string; new_state?: HassState | null };
}

interface RegistryEntry {
  entity_id: string;
  labels?: string[];
}

interface Label {
  label_id: string;
  name: string;
}

function readSettings(config: DeviceConfig, secrets: DeviceSecrets) {
  return {
    url: String(config.url ?? '').trim(),
    token: String(secrets.token ?? '').trim(),
    allowSelfSigned: config.allowSelfSigned === true,
    include: String(config.include ?? ''),
    exclude: String(config.exclude ?? ''),
    label: String(config.label ?? '').trim(),
  };
}

const timeOf = (state: HassState) => Date.parse(state.last_updated ?? '') || 0;

export function createHomeAssistantDriver(timings: Partial<HomeAssistantTimings> = {}) {
  const t = { ...DEFAULT_TIMINGS, ...timings };

  return defineDriver({
    manifest,

    create(ctx: DriverContext) {
      let connection: HassConnection | undefined;
      let settings: ReturnType<typeof readSettings>;
      let baseUrl = '';
      let filter: EntityFilter = () => false;
      let labelsByEntity = new Map<string, string[]>();
      let registryTimer: NodeJS.Timeout | undefined;
      let ready = false;

      /** Latest state of every supported Home Assistant entity, included or not. */
      const states = new Map<string, HassState>();
      /** What was last sent for each included entity, to send only changes. */
      const published = new Map<
        string,
        { definition: string; availability: string; states: Map<string, string> }
      >();

      const included = (entityId: string) => filter(entityId, labelsByEntity.get(entityId) ?? []);

      function describeIncluded(): Map<string, EntityDescription> {
        const result = new Map<string, EntityDescription>();
        for (const [entityId, state] of states) {
          if (!included(entityId)) continue;
          const description = describeEntity(state, baseUrl);
          if (description) result.set(entityId, description);
        }
        return result;
      }

      /** Send entity definitions if they changed, then any changed states and availability. */
      function publish(descriptions: Map<string, EntityDescription>, force = false): void {
        const definitionsChanged =
          force ||
          descriptions.size !== published.size ||
          [...descriptions].some(
            ([id, d]) => published.get(id)?.definition !== JSON.stringify(d.definition),
          );
        if (definitionsChanged) {
          const definitions: LocalEntityDefinition[] = [...descriptions.values()]
            .map((d) => d.definition)
            .sort((a, b) => a.key.localeCompare(b.key));
          ctx.setEntities(definitions);
          for (const id of [...published.keys()]) {
            if (!descriptions.has(id)) published.delete(id);
          }
          for (const [id, d] of descriptions) {
            const definition = JSON.stringify(d.definition);
            if (published.get(id)?.definition === definition) continue;
            // The server keeps the state of capabilities an entity still has; sending it again
            // is harmless, and covers capabilities that are new.
            published.set(id, { definition, availability: '', states: new Map() });
          }
          reportMatchCount(descriptions.size);
        }
        for (const [id, d] of descriptions) sendStates(id, d);
      }

      let warnedEmpty = false;
      function reportMatchCount(count: number): void {
        if (count === 0 && !warnedEmpty) {
          warnedEmpty = true;
          ctx.updateStatus('unknown_warning', 'No Home Assistant entities match the filter');
        } else if (count > 0 && warnedEmpty) {
          warnedEmpty = false;
          ctx.updateStatus('ok');
        }
      }

      function sendStates(entityId: string, description: EntityDescription): void {
        const record = published.get(entityId);
        if (!record) return;
        const availability = JSON.stringify(description.availability);
        if (record.availability !== availability) {
          record.availability = availability;
          ctx.setEntityAvailability(entityId, description.availability as Availability);
        }
        for (const update of description.states) {
          const json = JSON.stringify(update.state);
          if (record.states.get(update.capability) === json) continue;
          record.states.set(update.capability, json);
          ctx.updateState(entityId, update.capability, update.state as never);
        }
      }

      /** Apply one entity's new state (or its removal) and send what changed. */
      function applyChange(entityId: string, state: HassState | null): void {
        if (!SUPPORTED.has(domainOf(entityId))) return;
        if (state === null) {
          if (!states.delete(entityId)) return;
        } else {
          const previous = states.get(entityId);
          if (previous && timeOf(previous) > timeOf(state)) return;
          states.set(entityId, state);
        }
        if (!ready || !included(entityId)) return;

        const description = state ? describeEntity(state, baseUrl) : null;
        const record = published.get(entityId);
        if (
          !description ||
          !record ||
          record.definition !== JSON.stringify(description.definition)
        ) {
          publish(describeIncluded());
        } else {
          sendStates(entityId, description);
        }
      }

      async function loadStates(conn: HassConnection): Promise<void> {
        const all = await conn.request<HassState[]>({ type: 'get_states' });
        for (const state of all) {
          if (state && typeof state.entity_id === 'string') {
            const previous = states.get(state.entity_id);
            if (
              SUPPORTED.has(domainOf(state.entity_id)) &&
              !(previous && timeOf(previous) > timeOf(state))
            ) {
              states.set(state.entity_id, state);
            }
          }
        }
      }

      /** Read the label and entity registries and rebuild the filter. */
      async function loadLabels(conn: HassConnection): Promise<void> {
        const [labels, entries] = await Promise.all([
          conn.request<Label[]>({ type: 'config/label_registry/list' }),
          conn.request<RegistryEntry[]>({ type: 'config/entity_registry/list' }),
        ]);
        const wanted = settings.label.toLowerCase();
        const label = labels.find((l) => l.label_id === wanted || l.name.toLowerCase() === wanted);
        if (!label) {
          ctx.updateStatus('bad_config', `Home Assistant has no label "${settings.label}"`);
          throw new Error(`Home Assistant has no label "${settings.label}"`);
        }
        labelsByEntity = new Map(entries.map((e) => [e.entity_id, e.labels ?? []]));
        filter = compileFilter({
          include: settings.include,
          exclude: settings.exclude,
          labelIds: [label.label_id],
        });
      }

      function scheduleRegistryReload(conn: HassConnection): void {
        clearTimeout(registryTimer);
        registryTimer = setTimeout(() => {
          loadLabels(conn)
            .then(() => publish(describeIncluded()))
            .catch((error: Error) => {
              if (connection === conn) ctx.connectionLost(`Re-reading labels: ${error.message}`);
            });
        }, t.registryDebounceMs);
      }

      return {
        async init(config, secrets) {
          settings = readSettings(config, secrets);
          ready = false;
          states.clear();
          published.clear();
          labelsByEntity = new Map();
          baseUrl = settings.url;
          filter = compileFilter({
            include: settings.include,
            exclude: settings.exclude,
            labelIds: [],
          });

          if (!settings.token) {
            ctx.updateStatus('bad_config', 'An access token is required');
            throw new Error('An access token is required');
          }

          let conn: HassConnection;
          try {
            conn = await HassConnection.connect({
              url: settings.url,
              token: settings.token,
              allowSelfSigned: settings.allowSelfSigned,
              timeoutMs: t.requestTimeoutMs,
              pingIntervalMs: t.pingIntervalMs,
              onClose: (reason) => {
                if (connection === conn) {
                  connection = undefined;
                  ctx.connectionLost(reason);
                }
              },
            });
          } catch (error) {
            if (error instanceof AuthError) {
              ctx.updateStatus('authentication_failure', `Access token refused: ${error.message}`);
            }
            throw error;
          }
          connection = conn;

          try {
            await conn.subscribe({ type: 'subscribe_events', event_type: 'state_changed' }, (e) => {
              const data = (e as StateChangedEvent).data;
              if (typeof data?.entity_id === 'string') {
                applyChange(data.entity_id, data.new_state ?? null);
              }
            });

            if (settings.label) {
              try {
                await loadLabels(conn);
              } catch (error) {
                if (error instanceof HassError && error.code === 'unauthorized') {
                  ctx.updateStatus(
                    'insufficient_permissions',
                    'Filtering by label needs an administrator token',
                  );
                }
                throw error;
              }
              for (const event of ['entity_registry_updated', 'label_registry_updated']) {
                await conn.subscribe({ type: 'subscribe_events', event_type: event }, () =>
                  scheduleRegistryReload(conn),
                );
              }
            }

            await loadStates(conn);
          } catch (error) {
            connection = undefined;
            conn.close();
            throw error;
          }

          ready = true;
          const descriptions = describeIncluded();
          // Clear any failure status left from an earlier attempt; publish() may warn instead.
          warnedEmpty = false;
          ctx.updateStatus('ok');
          ctx.log(
            'info',
            `Connected to Home Assistant ${conn.haVersion}; ${descriptions.size} entities included`,
          );
          publish(descriptions, true);
        },

        async destroy() {
          clearTimeout(registryTimer);
          registryTimer = undefined;
          const conn = connection;
          connection = undefined;
          conn?.close();
          ready = false;
        },

        async handleCommand(command: LocalCommand) {
          const conn = connection;
          if (!conn || !ready)
            throw new DriverError('unavailable', 'Not connected to Home Assistant');
          const state = states.get(command.entity);
          if (!state || !included(command.entity)) {
            throw new DriverError('unavailable', 'Home Assistant no longer has this entity');
          }
          if (state.state === 'unavailable') {
            throw new DriverError('unavailable', 'Unavailable in Home Assistant');
          }

          const call = serviceCallFor(state, command);
          try {
            await conn.request({
              type: 'call_service',
              domain: call.domain,
              service: call.service,
              ...(call.data ? { service_data: call.data } : {}),
              target: { entity_id: command.entity },
            });
          } catch (error) {
            if (error instanceof RequestTimeout) throw new DriverError('timeout', error.message);
            if (error instanceof HassError) {
              const code = ['invalid_format', 'service_validation_error', 'not_found'].includes(
                error.code,
              )
                ? 'invalid_params'
                : 'device_error';
              throw new DriverError(code, error.message);
            }
            throw error;
          }
        },
      };
    },
  });
}

export default createHomeAssistantDriver();
