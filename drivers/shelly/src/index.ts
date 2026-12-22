/**
 * Shelly driver: one device per Shelly relay, switch or plug. Each output is a `switch`
 * (`relay1`, `relay2`, …), with its power use as a `sensor` (`relay1-power`) where the device
 * measures it, and each wall-switch input is a `sensor` (`input1`).
 *
 * `GET /shelly` answers without a login on every generation and says which one it is; the rest
 * is up to Gen1Client (HTTP, polled) or Gen2Client (WebSocket, pushed).
 */
import {
  DriverError,
  defineDriver,
  type DeviceConfig,
  type DeviceSecrets,
  type DriverContext,
  type DriverInstance,
} from '@enlighten/core';
import {
  AuthError,
  getJson,
  type Address,
  type ClientEvents,
  type ShellyClient,
} from './client.ts';
import { Gen1Client } from './gen1.ts';
import { Gen2Client } from './gen2.ts';
import { manifest } from './manifest.ts';
import { entitiesOf, inputKey, powerKey, relayKey, type Snapshot } from './snapshot.ts';

export { manifest };

export interface ShellyOptions {
  /** Two in a row (a sign-in) must fit in the server's 5 s command timeout. */
  requestTimeoutMs?: number;
  /** Gen2 and later: how often to re-read the whole status. */
  refreshMs?: number;
}

export function addressOf(
  config: DeviceConfig,
  secrets: DeviceSecrets,
  timeoutMs: number,
): Address {
  return {
    host: `${String(config.host ?? '').trim()}:${Number(config.port ?? 80)}`,
    username: String(config.username || 'admin'),
    password: String(secrets.password ?? ''),
    timeoutMs,
  };
}

/** Find out what is at the address and make the right client for it. Not yet connected. */
export async function identify(
  address: Address,
  options: { pollMs: number; refreshMs: number },
  events: ClientEvents,
): Promise<{ client: ShellyClient; description: string }> {
  const info = await getJson(address, '/shelly');
  if (typeof info.gen === 'number' && info.gen >= 2) {
    return {
      client: new Gen2Client(address, events, { refreshMs: options.refreshMs }),
      description: `${String(info.app ?? 'Shelly')} (${String(info.model ?? '?')}, Gen${info.gen}, firmware ${String(info.ver ?? '?')})`,
    };
  }
  if (typeof info.type === 'string') {
    return {
      client: new Gen1Client(address, info.type, options.pollMs, events),
      description: `${info.type} (Gen1, firmware ${String(info.fw ?? '?')})`,
    };
  }
  throw new DriverError('device_error', 'The device at this address isn’t a Shelly');
}

export function createShellyDriver(
  ctx: DriverContext,
  options: ShellyOptions = {},
): DriverInstance {
  let client: ShellyClient | undefined;
  /** Bumped on every init and destroy, so an old connection reports nothing. */
  let generation = 0;
  let latest: Snapshot | undefined;
  let layout = '';
  let warning = '';

  const report = (snapshot: Snapshot) => {
    latest = snapshot;
    const entities = entitiesOf(snapshot);
    const nextLayout = JSON.stringify(entities);
    if (nextLayout !== layout) {
      layout = nextLayout;
      ctx.setEntities(entities);
    }
    for (const { id, on, power } of snapshot.relays) {
      if (on !== null) ctx.updateState(relayKey(id), 'switch', { on });
      if (power !== undefined) ctx.updateState(powerKey(id), 'sensor', { value: power });
    }
    for (const { id, on } of snapshot.inputs) {
      ctx.updateState(inputKey(id), 'sensor', { value: on });
    }
    const nextWarning = snapshot.problems.join('; ');
    if (nextWarning !== warning) {
      warning = nextWarning;
      if (warning) ctx.updateStatus('unknown_warning', warning);
      else ctx.updateStatus('ok');
    }
  };

  return {
    async init(config, secrets) {
      const mine = ++generation;
      latest = undefined;
      layout = '';
      warning = '';
      const current = () => mine === generation;
      const address = addressOf(config, secrets, options.requestTimeoutMs ?? 2_000);
      try {
        const found = await identify(
          address,
          {
            pollMs: Math.max(1, Number(config.pollInterval ?? 2)) * 1000,
            refreshMs: options.refreshMs ?? 15_000,
          },
          {
            snapshot: (snapshot) => current() && report(snapshot),
            lost: (reason) => current() && ctx.connectionLost(reason),
            debug: (text) => ctx.log('debug', text),
          },
        );
        if (!current()) return;
        client = found.client;
        await client.connect();
        if (current()) ctx.log('info', `Connected to ${found.description}`);
      } catch (error) {
        if (current()) {
          client?.close();
          client = undefined;
          if (error instanceof AuthError) ctx.updateStatus('authentication_failure', error.message);
        }
        throw error;
      }
    },

    async destroy() {
      generation++;
      client?.close();
      client = undefined;
    },

    async handleCommand(command) {
      const relay = latest?.relays.find(({ id }) => relayKey(id) === command.entity);
      if (command.capability !== 'switch' || !relay) {
        throw new DriverError(
          'unsupported',
          `${command.entity} can’t ${command.capability}.${command.action}`,
        );
      }
      if (!client) throw new DriverError('unavailable', 'Not connected to the Shelly');
      await client.setRelay(
        relay.id,
        command.action === 'toggle' ? 'toggle' : command.params.on ? 'on' : 'off',
      );
    },
  };
}

export default defineDriver({ manifest, create: (ctx) => createShellyDriver(ctx) });
