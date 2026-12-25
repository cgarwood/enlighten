/**
 * Shure wireless receivers: ULX-D, QLX-D, SLX-D and Axient Digital, over Shure's command strings
 * (protocol.ts). The receiver reports changes by itself and sends levels at a set interval.
 *
 * Entities for each channel n, as in the simulator's `wireless` profile:
 *
 * - `rx-<n>`: the channel's audio `meter`, and `mute` if the receiver has one
 * - `rx-<n>-battery`, `rx-<n>-runtime`, `rx-<n>-pack`: sensors, about the transmitter
 * - `rx-<n>-rf` (bars), `rx-<n>-rf-level` (dBm), `rx-<n>-frequency`: sensors
 */
import { Socket } from 'node:net';
import {
  DriverError,
  defineDriver,
  type DeviceConfig,
  type DriverContext,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import { connectTcp } from '@enlighten/driver-kit';
import { DEFAULT_PORT, manifest } from './manifest.ts';
import {
  ShureParser,
  applyReport,
  batteryPercent,
  getAll,
  getMeterRate,
  packState,
  parseSample,
  rfBars,
  setMeterRate,
  setMute,
  type Channel,
  type ShureMessage,
} from './protocol.ts';

export interface ShureTimings {
  connectTimeoutMs: number;
  /** How long to wait for the first answer. */
  firstReplyTimeoutMs: number;
  /** The receiver has told everything once it has been quiet this long. Nothing marks the end. */
  settleMs: number;
  /** Stop waiting for that after this long. */
  settleLimitMs: number;
  /** How often to ask something, to notice a dead connection and metering that was turned off. */
  heartbeatMs: number;
  staleMs: number;
  /** A command must be confirmed within this. */
  confirmTimeoutMs: number;
  /** RF readings change with every sample; report them at most this often. */
  rfEveryMs: number;
}

const DEFAULT_TIMINGS: ShureTimings = {
  connectTimeoutMs: 10_000,
  firstReplyTimeoutMs: 5_000,
  settleMs: 400,
  settleLimitMs: 4_000,
  heartbeatMs: 10_000,
  staleMs: 25_000,
  confirmTimeoutMs: 2_000,
  rfEveryMs: 1_000,
};

const METER_FLOOR = -60;

interface Receiver extends Channel {
  rfReportedAt?: number;
}

interface Waiting {
  channel: number;
  resolve: () => void;
  reject: (error: Error) => void;
}

/** Create the driver; tests pass shorter timings. */
export function createShureDriver(timings: Partial<ShureTimings> = {}) {
  const t = { ...DEFAULT_TIMINGS, ...timings };

  return defineDriver({
    manifest,
    create(ctx: DriverContext) {
      let socket: Socket | undefined;
      let meterMs = 200;
      /** False until the first reports are in, and entities can be declared. */
      let ready = false;
      let declared = '';
      let model = '';
      let warnedOfSample = false;
      let lastReceived = 0;
      let heartbeat: NodeJS.Timeout | undefined;
      let onReport: (() => void) | undefined;
      const channels = new Map<number, Receiver>();
      const waiting = new Set<Waiting>();

      /** Channels of a receiver. Other Shure devices on this port, like chargers, have no frequency. */
      const receivers = () =>
        [...channels].filter(([, c]) => c.frequencyMHz !== undefined).sort(([a], [b]) => a - b);

      const entities = (): LocalEntityDefinition[] =>
        receivers().flatMap(([n, c]): LocalEntityDefinition[] => {
          const name = c.name || `Wireless ${n}`;
          const sensor = (key: string, label: string, meta: object = {}) => ({
            key: `rx-${n}-${key}`,
            name: `${name} ${label}`,
            capabilities: { sensor: meta },
          });
          return [
            {
              key: `rx-${n}`,
              name,
              capabilities: {
                ...(c.muted === undefined ? {} : { mute: {} }),
                meter: {
                  channels: ['Level'],
                  unit: 'dBFS',
                  range: { min: METER_FLOOR, max: 0 },
                },
              },
            },
            sensor('battery', 'battery', { unit: '%', deviceClass: 'battery' }),
            sensor('runtime', 'battery time', { unit: 'min', deviceClass: 'duration' }),
            sensor('pack', 'pack'),
            sensor('rf', 'RF', { unit: 'bars' }),
            sensor('rf-level', 'RF level', { unit: 'dBm', deviceClass: 'signal_strength' }),
            sensor('frequency', 'frequency', { unit: 'MHz', deviceClass: 'frequency' }),
          ];
        });

      /** Report everything but the levels, declaring the entities first if they changed. */
      const publish = () => {
        if (!ready) return;
        const list = entities();
        const signature = JSON.stringify(list);
        if (signature !== declared) {
          declared = signature;
          ctx.setEntities(list);
        }
        for (const [n, c] of receivers()) {
          if (c.muted !== undefined) ctx.updateState(`rx-${n}`, 'mute', { muted: c.muted });
          const sensors = {
            battery: batteryPercent(c),
            runtime: c.batteryMinutes ?? null,
            pack: packState(c),
            frequency: c.frequencyMHz ?? null,
          };
          for (const [key, value] of Object.entries(sensors)) {
            ctx.updateState(`rx-${n}-${key}`, 'sensor', { value });
          }
        }
      };

      const channel = (n: number): Receiver => {
        let c = channels.get(n);
        if (!c) channels.set(n, (c = {}));
        return c;
      };

      const onSample = (n: number, fields: string[]) => {
        const c = channels.get(n);
        if (!ready || c?.frequencyMHz === undefined) return;
        const levels = parseSample(fields);
        if (!levels) {
          if (!warnedOfSample) ctx.log('warn', `Unknown level format: ${fields.join(' ')}`);
          warnedOfSample = true;
          return;
        }
        const audio = Math.min(0, Math.max(METER_FLOOR, levels.audioDb));
        ctx.publishTelemetry(`rx-${n}`, 'meter', [audio]);
        const now = Date.now();
        if (c.rfReportedAt !== undefined && now - c.rfReportedAt < t.rfEveryMs) return;
        c.rfReportedAt = now;
        // With the transmitter off, the receiver still measures noise or somebody else's signal.
        ctx.updateState(`rx-${n}-rf`, 'sensor', {
          value: c.transmitter === null ? 0 : rfBars(levels),
        });
        ctx.updateState(`rx-${n}-rf-level`, 'sensor', { value: levels.rfDbm });
      };

      const handle = (message: ShureMessage) => {
        if (message.type === 'sample') {
          onSample(message.channel, message.fields);
          return;
        }
        if (message.type === 'error') {
          // An error doesn't say what it answers; commands are answered in order.
          const [first] = waiting;
          if (first) first.reject(new DriverError('device_error', 'The receiver refused'));
          else ctx.log('debug', 'The receiver refused a message');
          return;
        }
        const { channel: n, property, value } = message;
        if (n === null) {
          if (property === 'MODEL') model = value;
        } else if (applyReport(channel(n), property, value)) {
          publish();
          if (property === 'AUDIO_MUTE') {
            for (const w of [...waiting]) if (w.channel === n) w.resolve();
          }
        }
        onReport?.();
      };

      const send = (text: string) => {
        if (!socket || socket.destroyed) {
          throw new DriverError('unavailable', 'Not connected to the receiver');
        }
        socket.write(text);
      };

      const teardown = () => {
        clearInterval(heartbeat);
        heartbeat = onReport = undefined;
        ready = false;
        for (const w of [...waiting]) {
          w.reject(new DriverError('unavailable', 'Lost connection to the receiver'));
        }
        socket?.removeAllListeners();
        // A late error on a socket that is going away has nobody left to hear it.
        socket?.on('error', () => {});
        socket?.destroy();
        socket = undefined;
      };

      const lost = (reason: string) => {
        teardown();
        ctx.connectionLost(reason);
      };

      /** Ask for everything and wait until it has arrived. */
      const discover = (connection: Socket, address: string) =>
        new Promise<void>((resolve, reject) => {
          let settled: NodeJS.Timeout | undefined;
          let limit: NodeJS.Timeout | undefined;
          const finish = (error?: Error) => {
            clearTimeout(silence);
            clearTimeout(settled);
            clearTimeout(limit);
            onReport = undefined;
            connection.off('error', finish);
            connection.off('close', closed);
            if (error) reject(error);
            else resolve();
          };
          const closed = () => finish(new Error(`${address} closed the connection`));
          const silence = setTimeout(
            () =>
              finish(
                new Error(`Connected to ${address}, but it didn't answer. Is it a Shure receiver?`),
              ),
            t.firstReplyTimeoutMs,
          );
          onReport = () => {
            clearTimeout(silence);
            clearTimeout(settled);
            settled = setTimeout(finish, t.settleMs);
            limit ??= setTimeout(finish, t.settleLimitMs);
          };
          connection.once('error', finish);
          connection.once('close', closed);
          send(getAll);
        });

      const confirmedMute = (n: number, value: 'ON' | 'OFF' | 'TOGGLE') =>
        new Promise<void>((resolve, reject) => {
          const done = () => {
            clearTimeout(timer);
            waiting.delete(entry);
          };
          const entry: Waiting = {
            channel: n,
            resolve: () => {
              done();
              resolve();
            },
            reject: (error) => {
              done();
              reject(error);
            },
          };
          const timer = setTimeout(
            () => entry.reject(new DriverError('timeout', 'The receiver did not confirm')),
            t.confirmTimeoutMs,
          );
          waiting.add(entry);
          try {
            send(setMute(n, value));
          } catch (error) {
            entry.reject(error as Error);
          }
        });

      return {
        async init(config: DeviceConfig) {
          const host = String(config.host ?? '');
          const port = Number(config.port ?? DEFAULT_PORT);
          const address = `${host}:${port}`;
          meterMs = Number(config.meterMs ?? 200);
          channels.clear();
          declared = model = '';
          warnedOfSample = false;

          const parser = new ShureParser();
          const connection = new Socket();
          socket = connection;
          connection.setEncoding('latin1');
          connection.on('data', (chunk: string) => {
            lastReceived = Date.now();
            for (const message of parser.push(chunk)) handle(message);
          });
          await connectTcp(connection, { host, port, timeoutMs: t.connectTimeoutMs });
          await discover(connection, address);

          const found = receivers();
          if (found.length === 0) {
            throw new Error(`${address} answered, but reported no wireless channels`);
          }
          connection.on('error', (error) => ctx.log('warn', `Socket error: ${error.message}`));
          connection.on('close', () => lost('The receiver closed the connection'));

          ready = true;
          publish();
          for (const [n] of found) {
            ctx.updateState(`rx-${n}-rf`, 'sensor', { value: null });
            ctx.updateState(`rx-${n}-rf-level`, 'sensor', { value: null });
            send(setMeterRate(n, meterMs));
          }
          ctx.log(
            'info',
            `Connected to ${model || 'Shure receiver'} at ${address}: ${found.length} channels`,
          );

          heartbeat = setInterval(() => {
            if (Date.now() - lastReceived > t.staleMs) {
              lost('The receiver stopped answering');
              return;
            }
            for (const [n, c] of receivers()) {
              // Another controller may turn metering off; a different rate is left as it is.
              send(c.meterRate === 0 ? setMeterRate(n, meterMs) : getMeterRate(n));
            }
          }, t.heartbeatMs);
        },

        async destroy() {
          teardown();
        },

        async handleCommand(command: LocalCommand) {
          const n = Number(/^rx-(\d+)$/.exec(command.entity)?.[1]);
          const c = channels.get(n);
          if (command.capability !== 'mute' || !c) {
            throw new DriverError('unsupported', `${command.entity} is read-only`);
          }
          if (c.muted === undefined) {
            throw new DriverError('unsupported', 'This receiver has no mute');
          }
          const value =
            command.action === 'toggle' ? 'TOGGLE' : command.params.muted ? 'ON' : 'OFF';
          await confirmedMute(n, value);
        },
      };
    },
  });
}

export default createShureDriver();
