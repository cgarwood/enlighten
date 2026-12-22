/**
 * RossTalk driver: sends RossTalk commands to one device, and listens for RossTalk commands
 * from anything on the network, so a Carbonite custom control, a DashBoard panel or Companion
 * can start Enlighten automations.
 *
 * Nothing is configured per command. What to send is written in automations and on buttons
 * (`rosstalk.send` with `command: GPI 5`); what to react to is written in an automation's
 * trigger (`trigger: rosstalk`, `text: GPI 5`). Every received line becomes an event, and the
 * host passes on only the ones some trigger is watching for.
 *
 * Sending uses one TCP connection, opened on the first command and closed after a quiet
 * minute, because most Ross devices expect a client to connect, send and stay connected, and
 * none answer. A device that is off doesn't take the listener down with it: the device stays
 * connected and the failing command reports the error.
 */
import net from 'node:net';
import {
  DriverError,
  defineDriver,
  type DeviceConfig,
  type DriverContext,
  type DriverInstance,
  type LocalCommand,
  type RossTalkEvent,
} from '@enlighten/core';
import { messageOf } from '@enlighten/driver-kit';
import { manifest } from './manifest.ts';
import { encodeCommand, LineSplitter, parseLine } from './protocol.ts';

export { manifest };

const CONNECT_TIMEOUT_MS = 3_000;
const IDLE_CLOSE_MS = 60_000;
/** The "last message" entity updates at most this often. */
const LAST_MESSAGE_INTERVAL_MS = 250;

interface Settings {
  host: string;
  port: number;
  listen: boolean;
  listenPort: number;
  allowFrom: Set<string>;
}

function settingsOf(config: DeviceConfig): Settings {
  return {
    host: String(config.host ?? '').trim(),
    port: Number(config.port ?? 7788),
    listen: config.listen !== false,
    listenPort: Number(config.listenPort ?? 7788),
    allowFrom: new Set(
      String(config.allowFrom ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  };
}

/** `::ffff:10.0.0.5` (an IPv4 client of a dual-stack server) is `10.0.0.5`. */
const plainAddress = (address: string | undefined) => (address ?? '').replace(/^::ffff:/, '');

export function createRossTalkDriver(ctx: DriverContext): DriverInstance {
  let settings: Settings | undefined;
  let server: net.Server | undefined;
  const clients = new Set<net.Socket>();
  let out: net.Socket | undefined;
  let connecting: Promise<net.Socket> | undefined;
  let idleTimer: NodeJS.Timeout | undefined;
  let lastShown = 0;
  let lastTimer: NodeJS.Timeout | undefined;
  let pendingLast: string | undefined;
  let listening = '';

  const showLast = (text: string) => {
    pendingLast = text;
    if (lastTimer) return;
    const flush = () => {
      lastTimer = undefined;
      if (pendingLast === undefined) return;
      lastShown = Date.now();
      ctx.updateState('last-message', 'status', { value: pendingLast, severity: 'ok' });
      pendingLast = undefined;
    };
    const wait = LAST_MESSAGE_INTERVAL_MS - (Date.now() - lastShown);
    if (wait <= 0) flush();
    else lastTimer = setTimeout(flush, wait);
  };

  const received = (event: RossTalkEvent, from: string) => {
    ctx.log('debug', `Received "${event.text}" from ${from}`);
    ctx.emitEvent('rosstalk', 'rosstalk', event);
    showLast(`${event.text} (from ${from})`);
  };

  const accept = (socket: net.Socket) => {
    const from = plainAddress(socket.remoteAddress);
    if (settings!.allowFrom.size > 0 && !settings!.allowFrom.has(from)) {
      ctx.log('warn', `Refused a RossTalk connection from ${from}: not in the allowed list`);
      socket.destroy();
      return;
    }
    clients.add(socket);
    socket.setEncoding('latin1');
    socket.setTimeout(10 * 60_000, () => socket.destroy());
    const lines = new LineSplitter();
    const handle = (line: string) => {
      const event = parseLine(line);
      if (event) received(event, from);
    };
    socket.on('data', (chunk: string) => lines.push(chunk).forEach(handle));
    socket.on('end', () => lines.end().forEach(handle));
    socket.on('error', () => {});
    socket.on('close', () => clients.delete(socket));
  };

  const closeOut = () => {
    clearTimeout(idleTimer);
    out?.destroy();
    out = undefined;
    connecting = undefined;
  };

  const connectOut = (): Promise<net.Socket> => {
    if (out && !out.destroyed) return Promise.resolve(out);
    const { host, port } = settings!;
    connecting ??= new Promise<net.Socket>((resolve, reject) => {
      const socket = net.connect({ host, port });
      const fail = (error: Error) => {
        socket.destroy();
        connecting = undefined;
        reject(error);
      };
      socket.setTimeout(CONNECT_TIMEOUT_MS, () => fail(new Error('timed out connecting')));
      socket.once('error', fail);
      socket.once('connect', () => {
        socket.setTimeout(0);
        socket.removeListener('error', fail);
        socket.on('error', (error) => ctx.log('debug', `RossTalk connection: ${error.message}`));
        socket.on('close', () => {
          if (out === socket) out = undefined;
        });
        // Devices may answer; nothing they say is needed.
        socket.on('data', () => {});
        out = socket;
        connecting = undefined;
        resolve(socket);
      });
    });
    return connecting;
  };

  const send = async (command: string) => {
    if (!settings?.host) {
      throw new DriverError('unavailable', 'No device to send to: set its IP address first');
    }
    let socket: net.Socket;
    try {
      socket = await connectOut();
    } catch (error) {
      const reason = messageOf(error);
      ctx.updateStatus('unknown_warning', `Can't reach ${settings.host}: ${reason}`);
      throw new DriverError('unavailable', `Can't reach ${settings.host}: ${reason}`);
    }
    await new Promise<void>((resolve, reject) =>
      socket.write(encodeCommand(command), 'latin1', (error) =>
        error ? reject(error) : resolve(),
      ),
    ).catch((error: unknown) => {
      closeOut();
      throw new DriverError('device_error', `Sending failed: ${String(error)}`);
    });
    ctx.updateStatus('ok', listening || undefined);
    clearTimeout(idleTimer);
    idleTimer = setTimeout(closeOut, IDLE_CLOSE_MS);
  };

  return {
    async init(config) {
      settings = settingsOf(config);
      if (!settings.host && !settings.listen) {
        ctx.updateStatus('bad_config', 'Set a device to send to, or turn on receiving');
        throw new Error('Nothing to do: no device to send to and not receiving');
      }
      ctx.setEntities([
        { key: 'rosstalk', name: 'RossTalk', capabilities: { rosstalk: {} } },
        { key: 'last-message', name: 'Last command received', capabilities: { status: {} } },
      ]);
      ctx.updateState('last-message', 'status', { value: 'None yet', severity: 'ok' });

      listening = '';
      if (settings.listen) {
        const port = settings.listenPort;
        server = net.createServer(accept);
        await new Promise<void>((resolve, reject) => {
          server!.once('error', (error: NodeJS.ErrnoException) =>
            reject(
              new Error(
                error.code === 'EADDRINUSE'
                  ? `Port ${port} is already in use by another program`
                  : `Can't listen on port ${port}: ${error.message}`,
              ),
            ),
          );
          server!.listen(port, () => resolve());
        });
        server.on('error', (error) => ctx.connectionLost(`Listener failed: ${error.message}`));
        listening = `Listening on port ${port}`;
      }
      ctx.updateStatus('ok', listening || undefined);
    },

    async destroy() {
      clearTimeout(lastTimer);
      lastTimer = undefined;
      pendingLast = undefined;
      closeOut();
      for (const client of clients) client.destroy();
      clients.clear();
      const closing = server;
      server = undefined;
      if (closing) await new Promise<void>((resolve) => closing.close(() => resolve()));
    },

    async handleCommand(command: LocalCommand) {
      if (command.capability !== 'rosstalk' || command.action !== 'send') {
        throw new DriverError('unsupported', 'RossTalk only sends commands');
      }
      await send(command.params.command);
    },
  };
}

export default defineDriver({ manifest, create: createRossTalkDriver });
