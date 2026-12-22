/**
 * Bitfocus Companion driver.
 *
 * - `companion`: press any button by its page, row and column, from automations and dashboards.
 * - `button-1-0-2`: a live button, as Companion draws it (satellite.ts).
 * - `atem.pgm1_input`, `custom.cue`: variables, which have to be polled, over HTTP.
 * - `connection-atem`: a Companion connection's health, and `connection-atem.restart`.
 *
 * Commands and variables use HTTP; live buttons use a Satellite connection of their own. If only
 * that one fails, everything else keeps working and the device shows a warning.
 */
import { createHash } from 'node:crypto';
import {
  DriverError,
  defineDriver,
  type DeviceConfig,
  type DriverContext,
  type DriverInstance,
  type LocalEntityDefinition,
} from '@enlighten/core';
import { messageOf } from '@enlighten/driver-kit';
import { CompanionApi, type ButtonAction, type Connection } from './api.ts';
import {
  buttonKey,
  keyPart,
  locationText,
  parseButtons,
  parseVariables,
  type Location,
  type Variable,
} from './lists.ts';
import { manifest } from './manifest.ts';
import { SatelliteConnection, type Face } from './satellite.ts';

export { manifest };

export interface CompanionTimings {
  /** Each request. A command must fit in the server's 5 s. */
  requestTimeoutMs: number;
  connectionsMs: number;
  /** How long after losing the Satellite connection to try again. */
  satelliteRetryMs: number;
  /** A held button that isn't held again within this time is released. */
  holdMs: number;
  /** At most one new look per button in this time. */
  faceMs: number;
}

const DEFAULT_TIMINGS: CompanionTimings = {
  requestTimeoutMs: 3_000,
  connectionsMs: 5_000,
  satelliteRetryMs: 5_000,
  holdMs: 3_000,
  faceMs: 200,
};

/** Variables read at the same time. */
const PARALLEL_READS = 6;
/** Pictures kept per button, for panels a moment behind. */
const PICTURES_KEPT = 5;

interface LiveButton {
  location: Location;
  key: string;
  /** By asset path, oldest first. */
  pictures: Map<string, Buffer>;
  next: Face | undefined;
  timer: NodeJS.Timeout | undefined;
}

export function connectionStatus(connection: Connection): {
  value: string;
  severity: 'ok' | 'warning' | 'error';
} {
  if (!connection.enabled) return { value: 'Disabled', severity: 'ok' };
  const { status } = connection;
  const severity =
    status?.category === 'good' ? 'ok' : status?.category === 'error' ? 'error' : 'warning';
  const fallback = severity === 'ok' ? 'OK' : (status?.level ?? 'Unknown');
  return { value: status?.message || fallback, severity };
}

/** Each connection with the key its entities use; labels that differ only by case get a number. */
export function keyedConnections(connections: Connection[]): Map<string, Connection> {
  const keyed = new Map<string, Connection>();
  for (const connection of connections) {
    const base = `connection-${keyPart(connection.label)}`;
    let key = base;
    for (let n = 2; keyed.has(key); n++) key = `${base}-${n}`;
    keyed.set(key, connection);
  }
  return keyed;
}

export function createCompanionDriver(
  ctx: DriverContext,
  timings: Partial<CompanionTimings> = {},
): DriverInstance {
  const t = { ...DEFAULT_TIMINGS, ...timings };
  /** Bumped on every init and destroy, so work left over from before reports nothing. */
  let generation = 0;
  let api: CompanionApi | undefined;
  let variables: Variable[] = [];
  let buttons = new Map<string, LiveButton>();
  let connections = new Map<string, Connection>();
  let layout = '';
  let satellite: SatelliteConnection | undefined;
  let timers = new Set<NodeJS.Timeout>();
  /** Buttons held down, by location, with the timer that releases them. */
  const held = new Map<string, { location: Location; timer: NodeJS.Timeout | undefined }>();
  /** The last request per button, so that a release can't overtake its press. */
  const queues = new Map<string, Promise<void>>();

  const later = (ms: number, work: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      work();
    }, ms);
    timers.add(timer);
  };

  // ---------- Entities ----------

  const declare = () => {
    const entities: LocalEntityDefinition[] = [
      { key: 'companion', name: 'Companion', capabilities: { companion: {} } },
      ...variables.map(({ key, connection, name }) => ({
        key,
        name: `${connection ?? 'custom'}:${name}`,
        capabilities: connection === undefined ? { sensor: {}, text: {} } : { sensor: {} },
      })),
      ...[...buttons.values()].map(({ key, location }) => ({
        key,
        name: `Button ${locationText(location)}`,
        capabilities: { button: {} },
      })),
      ...[...connections].flatMap(([key, { label }]) => [
        { key, name: label, capabilities: { status: {} } },
        { key: `${key}.restart`, name: `Restart ${label}`, capabilities: { trigger: {} } },
      ]),
    ];
    const next = JSON.stringify(entities);
    if (next === layout) return;
    layout = next;
    ctx.setEntities(entities);
  };

  // ---------- Polling ----------

  const readConnections = async (mine: number) => {
    const list = await api!.connections();
    if (mine !== generation) return;
    connections = keyedConnections(list ?? []);
    declare();
    for (const [key, connection] of connections) {
      ctx.updateState(key, 'status', connectionStatus(connection));
    }
  };

  const readVariable = async (variable: Variable, mine: number) => {
    const value = await api!.variable(variable);
    if (mine !== generation) return;
    if (value === undefined) {
      ctx.setEntityAvailability(variable.key, {
        online: false,
        reason: 'Companion has no such variable',
      });
      return;
    }
    ctx.updateState(variable.key, 'sensor', { value });
    if (variable.connection === undefined) {
      ctx.updateState(variable.key, 'text', { value: value === null ? '' : String(value) });
    }
    ctx.setEntityAvailability(variable.key, { online: true });
  };

  const readVariables = async (mine: number) => {
    const queue = [...variables];
    const reader = async () => {
      for (let next = queue.shift(); next && mine === generation; next = queue.shift()) {
        await readVariable(next, mine);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL_READS }, reader));
  };

  /** Repeat `work`; two failures in a row mean Companion is gone. */
  const poll = (mine: number, intervalMs: number, work: (mine: number) => Promise<void>) => {
    let failures = 0;
    const run = async () => {
      if (mine !== generation) return;
      try {
        await work(mine);
        failures = 0;
      } catch (error) {
        if (mine !== generation) return;
        if (++failures >= 2) {
          ctx.connectionLost(messageOf(error));
          return;
        }
      }
      if (mine === generation) later(intervalMs, () => void run());
    };
    later(intervalMs, () => void run());
  };

  // ---------- Live buttons ----------

  const showFace = (button: LiveButton) => {
    const face = button.next;
    if (!face) return;
    button.next = undefined;
    let image: string | undefined;
    if (face.png) {
      const { page, row, column } = button.location;
      const version = createHash('sha1').update(face.png).digest('hex').slice(0, 16);
      image = `button/${page}/${row}/${column}/${version}`;
      button.pictures.delete(image);
      button.pictures.set(image, face.png);
      for (const old of button.pictures.keys()) {
        if (button.pictures.size <= PICTURES_KEPT) break;
        button.pictures.delete(old);
      }
    }
    ctx.updateState(button.key, 'button', {
      text: face.text.slice(0, 1_000),
      color: face.color,
      background: face.background,
      pressed: face.pressed,
      ...(image ? { image } : {}),
    });
    ctx.setEntityAvailability(button.key, { online: true });
  };

  /** Show a look at once, then at most one per `faceMs`, always ending on the latest. */
  const receiveFace = (button: LiveButton, face: Face) => {
    button.next = face;
    if (button.timer) return;
    showFace(button);
    const again = () => {
      button.timer = undefined;
      if (!button.next) return;
      showFace(button);
      button.timer = setTimeout(again, t.faceMs);
    };
    button.timer = setTimeout(again, t.faceMs);
  };

  const connectSatellite = async (
    mine: number,
    address: { host: string; port: number; timeoutMs: number },
  ) => {
    const lost = (reason: string) => {
      if (mine !== generation) return;
      ctx.updateStatus('unknown_warning', `Live buttons: ${reason}`);
      for (const { key } of buttons.values()) {
        ctx.setEntityAvailability(key, { online: false, reason });
      }
      later(t.satelliteRetryMs, () => void connectSatellite(mine, address));
    };
    satellite = new SatelliteConnection(
      [...buttons.values()].map((b) => b.location),
      {
        face: (location, face) => {
          const button = buttons.get(location);
          if (mine === generation && button) receiveFace(button, face);
        },
        closed: lost,
        debug: (text) => ctx.log('debug', text),
      },
    );
    try {
      await satellite.connect(address);
      if (mine === generation) ctx.updateStatus('ok');
    } catch (error) {
      lost(messageOf(error));
    }
  };

  // ---------- Pressing ----------

  const send = (location: Location, action: Parameters<CompanionApi['button']>[1]) => {
    if (!api) throw new DriverError('unavailable', 'Not connected to Companion');
    const target = api;
    const id = locationText(location);
    const request = (queues.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(() => target.button(location, action));
    queues.set(id, request);
    const forget = () => {
      if (queues.get(id) === request) queues.delete(id);
    };
    request.then(forget, forget);
    return request;
  };

  const release = async (location: Location) => {
    const id = locationText(location);
    clearTimeout(held.get(id)?.timer);
    held.delete(id);
    await send(location, 'up');
  };

  /** Press down; with `limitMs`, released unless called again within that time. */
  const hold = async (location: Location, limitMs?: number) => {
    const id = locationText(location);
    const already = held.get(id);
    clearTimeout(already?.timer);
    const timer =
      limitMs === undefined
        ? undefined
        : setTimeout(() => {
            ctx.log('warn', `Released button ${id}: whoever held it stopped answering`);
            release(location).catch((error: unknown) =>
              ctx.log('error', `Couldn’t release button ${id}: ${messageOf(error)}`),
            );
          }, limitMs);
    held.set(id, { location, timer });
    // Held already: only the time it may stay down starts again.
    if (already && limitMs !== undefined) return;
    try {
      await send(location, 'down');
    } catch (error) {
      // Without an answer it may be down all the same, so then it stays due for release.
      if (!(error instanceof DriverError && error.code === 'timeout')) {
        clearTimeout(held.get(id)?.timer);
        held.delete(id);
      }
      throw error;
    }
  };

  const rotation = (direction: 'left' | 'right'): ButtonAction => `rotate-${direction}`;

  const settingsOf = (config: DeviceConfig) => {
    try {
      return {
        variables: parseVariables(String(config.variables ?? '')),
        locations: parseButtons(String(config.buttons ?? ''), {
          rows: Number(config.rows ?? 4),
          columns: Number(config.columns ?? 8),
        }),
      };
    } catch (error) {
      ctx.updateStatus('bad_config', messageOf(error));
      throw error;
    }
  };

  return {
    async init(config) {
      const mine = ++generation;
      const settings = settingsOf(config);
      const host = String(config.host ?? '').trim();
      variables = settings.variables;
      buttons = new Map(
        settings.locations.map((location) => [
          locationText(location),
          {
            location,
            key: buttonKey(location),
            pictures: new Map(),
            next: undefined,
            timer: undefined,
          },
        ]),
      );
      layout = '';
      api = new CompanionApi({
        host,
        port: Number(config.port ?? 8000),
        timeoutMs: t.requestTimeoutMs,
      });
      await readConnections(mine);
      await readVariables(mine);
      if (mine !== generation) return;
      if (buttons.size > 0) {
        await connectSatellite(mine, {
          host,
          port: Number(config.satellitePort ?? 16622),
          timeoutMs: t.requestTimeoutMs,
        });
      }
      if (mine !== generation) return;
      poll(mine, t.connectionsMs, readConnections);
      if (variables.length > 0) {
        poll(mine, Math.max(0.05, Number(config.pollInterval ?? 1)) * 1000, readVariables);
      }
    },

    async destroy() {
      generation++;
      for (const timer of timers) clearTimeout(timer);
      timers = new Set();
      for (const { timer } of buttons.values()) clearTimeout(timer);
      satellite?.close();
      satellite = undefined;
      // Companion would keep them down for ever.
      await Promise.allSettled([...held.values()].map(({ location }) => release(location)));
      api = undefined;
    },

    async handleCommand(command) {
      switch (command.capability) {
        case 'companion': {
          const { page, row, column } = command.params;
          const location = { page, row, column };
          switch (command.action) {
            case 'press':
              return send(location, 'press');
            case 'down':
              return hold(location);
            case 'up':
              return release(location);
            case 'rotate':
              return send(location, rotation(command.params.direction));
            case 'setStep':
              return send(location, `step?step=${command.params.step}`);
          }
          break;
        }
        case 'button': {
          const button = [...buttons.values()].find(({ key }) => key === command.entity);
          if (!button) break;
          switch (command.action) {
            case 'press':
              return send(button.location, 'press');
            case 'hold':
              return hold(button.location, t.holdMs);
            case 'release':
              // Already released if the panel was silent for too long.
              if (!held.has(locationText(button.location))) return;
              return release(button.location);
            case 'rotate':
              return send(button.location, rotation(command.params.direction));
          }
          break;
        }
        case 'text': {
          const variable = variables.find(({ key }) => key === command.entity);
          if (!variable || !api) break;
          await api.setCustomVariable(variable.name, command.params.value);
          await readVariable(variable, generation);
          return;
        }
        case 'trigger': {
          const connection = connections.get(command.entity.replace(/\.restart$/, ''));
          if (!connection || !api) break;
          return api.restartConnection(connection.id);
        }
      }
      throw new DriverError(
        'unsupported',
        `${command.entity} can’t ${command.capability}.${command.action}`,
      );
    },

    async fetchAsset(path) {
      for (const { pictures } of buttons.values()) {
        const data = pictures.get(path);
        if (data) return { contentType: 'image/png', data };
      }
      throw new DriverError('not_found', 'The button has changed since');
    },
  };
}

export default defineDriver({ manifest, create: (ctx) => createCompanionDriver(ctx) });
