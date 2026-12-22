/**
 * Blackmagic Videohub driver.
 *
 * Each router output becomes an entity (`out-1`, `out-2`, … numbered as on the chassis) with a
 * source-select capability whose options are the router's inputs, labelled as on the router.
 * Outputs locked by another client show as unavailable.
 *
 * Protocol details and their sources are in protocol.ts.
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
import { manifest } from './manifest.ts';
import {
  BlockParser,
  PING,
  interpretBlock,
  routeCommand,
  type DeviceInfo,
  type LockState,
  type VideohubMessage,
} from './protocol.ts';

export interface VideohubTimings {
  connectTimeoutMs: number;
  /** How long to wait for ACK/NAK before failing a command. */
  replyTimeoutMs: number;
  pingIntervalMs: number;
}

const DEFAULT_TIMINGS: VideohubTimings = {
  connectTimeoutMs: 10_000,
  replyTimeoutMs: 5_000,
  pingIntervalMs: 10_000,
};

interface PendingReply {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const outputKey = (index: number) => `out-${index + 1}`;
const inputId = (index: number) => `in-${index + 1}`;

/** Create the driver; tests pass shorter timings. */
export function createVideohubDriver(timings: Partial<VideohubTimings> = {}) {
  const t = { ...DEFAULT_TIMINGS, ...timings };

  return defineDriver({
    manifest,
    create(ctx: DriverContext) {
      let socket: Socket | undefined;
      let parser = new BlockParser();
      let pingTimer: NodeJS.Timeout | undefined;
      /** ACK/NAK replies arrive in the order commands were sent, so a queue matches them. */
      let replies: PendingReply[] = [];
      let ready = false;
      /** The server answers but has no router behind it, so nothing can be switched. */
      let absent = false;

      let device: DeviceInfo | undefined;
      const inputLabels = new Map<number, string>();
      const outputLabels = new Map<number, string>();
      const routes = new Map<number, number>();
      const locks = new Map<number, LockState>();
      const seen = new Set<string>();

      const inputCount = () => device?.videoInputs ?? Math.max(0, ...inputLabels.keys()) + 1;
      const outputCount = () => device?.videoOutputs ?? Math.max(0, ...outputLabels.keys()) + 1;
      const modelName = () => device?.modelName ?? 'Videohub';

      const options = () =>
        Array.from({ length: inputCount() }, (_, i) => ({
          id: inputId(i),
          label: inputLabels.get(i) || `Input ${i + 1}`,
        }));

      const publishEntities = () => {
        const entities: LocalEntityDefinition[] = Array.from({ length: outputCount() }, (_, i) => ({
          key: outputKey(i),
          name: outputLabels.get(i) || `Output ${i + 1}`,
          capabilities: { 'source-select': {} },
        }));
        ctx.setEntities(entities);
      };

      const publishRoute = (output: number, opts = options()) => {
        const input = routes.get(output);
        ctx.updateState(outputKey(output), 'source-select', {
          selected: input === undefined ? null : inputId(input),
          options: opts,
        });
      };

      const publishLock = (output: number) => {
        const lock = locks.get(output);
        ctx.setEntityAvailability(
          outputKey(output),
          lock === 'locked'
            ? { online: false, reason: 'Locked on the router by another user' }
            : { online: true },
        );
      };

      const publishAll = () => {
        publishEntities();
        const opts = options();
        for (let i = 0; i < outputCount(); i++) {
          publishRoute(i, opts);
          publishLock(i);
        }
      };

      const handle = (message: VideohubMessage) => {
        switch (message.type) {
          case 'ack':
          case 'nak': {
            const reply = replies.shift();
            if (!reply) return;
            clearTimeout(reply.timer);
            if (message.type === 'ack') reply.resolve();
            else
              reply.reject(new DriverError('device_error', 'The router refused the change (NAK)'));
            return;
          }
          case 'device':
            device = message.device;
            seen.add('device');
            if (!device.present) {
              absent = true;
              ctx.updateStatus('disconnected', `No router attached (${device.presence})`);
              return;
            }
            // A different router may be attached; the server will resend every block.
            if (ready) publishAll();
            if (absent) {
              absent = false;
              ctx.updateStatus('ok');
            }
            return;
          case 'input-labels':
            for (const [i, label] of message.labels) inputLabels.set(i, label);
            seen.add('inputs');
            if (ready) {
              const opts = options();
              for (let i = 0; i < outputCount(); i++) publishRoute(i, opts);
            }
            return;
          case 'output-labels':
            for (const [i, label] of message.labels) outputLabels.set(i, label);
            seen.add('outputs');
            if (ready) publishEntities();
            return;
          case 'output-routing':
            for (const [output, input] of message.routes) routes.set(output, input);
            seen.add('routing');
            if (ready) for (const output of message.routes.keys()) publishRoute(output);
            return;
          case 'output-locks':
            for (const [output, lock] of message.locks) locks.set(output, lock);
            if (ready) for (const output of message.locks.keys()) publishLock(output);
            return;
          case 'preamble':
          case 'other':
            return;
        }
      };

      const send = (text: string): Promise<void> =>
        new Promise((resolve, reject) => {
          if (!socket || socket.destroyed) {
            reject(new DriverError('unavailable', 'Not connected to the router'));
            return;
          }
          const timer = setTimeout(() => {
            replies = replies.filter((r) => r.timer !== timer);
            reject(new DriverError('timeout', 'The router did not answer'));
          }, t.replyTimeoutMs);
          replies.push({ resolve, reject, timer });
          socket.write(text, 'utf8');
        });

      const failReplies = (reason: string) => {
        for (const reply of replies) {
          clearTimeout(reply.timer);
          reply.reject(new DriverError('unavailable', reason));
        }
        replies = [];
      };

      const teardown = () => {
        clearInterval(pingTimer);
        pingTimer = undefined;
        failReplies('Disconnected from the router');
        socket?.removeAllListeners();
        socket?.destroy();
        socket = undefined;
      };

      return {
        async init(config: DeviceConfig) {
          const host = String(config.host ?? '');
          const port = Number(config.port ?? 9990);
          ready = false;
          absent = false;
          parser = new BlockParser();
          seen.clear();
          device = undefined;
          inputLabels.clear();
          outputLabels.clear();
          routes.clear();
          locks.clear();

          const connection = new Socket();
          socket = connection;
          connection.setEncoding('utf8');
          connection.setNoDelay(true);

          await new Promise<void>((resolve, reject) => {
            const fail = (error: Error) => {
              clearTimeout(timer);
              reject(error);
            };
            const timer = setTimeout(
              () =>
                fail(
                  new Error(
                    `No complete status from ${host}:${port} within ${t.connectTimeoutMs} ms`,
                  ),
                ),
              t.connectTimeoutMs,
            );
            connection.on('data', (chunk: string) => {
              for (const block of parser.push(chunk)) handle(interpretBlock(block));
              if (
                !ready &&
                device?.present &&
                ['inputs', 'outputs', 'routing'].every((s) => seen.has(s))
              ) {
                ready = true;
                clearTimeout(timer);
                resolve();
              }
            });
            connection.once('error', (error) => fail(error));
            connection.once('close', () => {
              if (!ready) fail(new Error(`Connection to ${host}:${port} closed`));
            });
            connection.connect(port, host);
          });

          connection.on('error', (error) => ctx.log('warn', `Socket error: ${error.message}`));
          connection.on('close', () => {
            teardown();
            ctx.connectionLost('The router closed the connection');
          });
          publishAll();
          ctx.log(
            'info',
            `Connected to ${modelName()}: ${inputCount()} inputs, ${outputCount()} outputs`,
          );

          // PING keeps the connection checked; an unanswered one means the router is gone.
          pingTimer = setInterval(() => {
            send(PING).catch(() => {
              if (socket === connection) {
                teardown();
                ctx.connectionLost('The router stopped answering');
              }
            });
          }, t.pingIntervalMs);
        },

        async destroy() {
          teardown();
        },

        async handleCommand(command: LocalCommand) {
          if (command.capability !== 'source-select') {
            throw new DriverError('unsupported', 'A Videohub output can only select a source');
          }
          const output = Number(/^out-(\d+)$/.exec(command.entity)?.[1]) - 1;
          const input = Number(/^in-(\d+)$/.exec(command.params.option)?.[1]) - 1;
          if (!(output >= 0 && output < outputCount())) {
            throw new DriverError('unknown_entity', `No output "${command.entity}"`);
          }
          if (!(input >= 0 && input < inputCount())) {
            throw new DriverError('invalid_params', `No input "${command.params.option}"`);
          }
          if (locks.get(output) === 'locked') {
            throw new DriverError('unavailable', 'This output is locked by another user');
          }
          await send(routeCommand(output, input));
        },
      };
    },
  });
}

export default createVideohubDriver();
