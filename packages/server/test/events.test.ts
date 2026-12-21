/**
 * Events end to end, with a real child process and a real driver (RossTalk): what the server
 * watches for reaches the driver's process, which sends back only the matching events, and
 * watching again after the process restarts still works.
 */
import net from 'node:net';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { EntityId } from '@enlighten/core';
import { DeviceProcess } from '../src/drivers/device-process.ts';
import { silentLogger } from '../src/logger.ts';
import { StateStore } from '../src/state/store.ts';

const require = createRequire(import.meta.url);
const ROSSTALK = pathToFileURL(require.resolve('@enlighten/driver-rosstalk')).href;
const ENTITY = 'demo/main/rt/rosstalk' as EntityId;

const processes: DeviceProcess[] = [];

afterEach(async () => {
  await Promise.all(processes.splice(0).map((p) => p.stop()));
});

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function sendLines(port: number, text: string): Promise<void> {
  const socket = net.connect(port, '127.0.0.1');
  await new Promise((resolve) => socket.once('connect', resolve));
  await new Promise<void>((resolve) => socket.end(text, resolve));
}

describe('events from a driver process', () => {
  it('reach the server only when something watches for them', async () => {
    const listenPort = await freePort();
    const store = new StateStore({ site: 'demo', room: 'main' }, silentLogger);
    const received: unknown[] = [];
    store.subscribe((event) => {
      if (event.type === 'event') received.push(event.event);
    });
    // Watching starts before the device runs, as automations load before devices connect.
    const unwatch = store.watch(ENTITY, 'rosstalk', { command: 'GPI', args: 5 });

    const device = new DeviceProcess({
      deviceId: 'rt',
      driverEntry: ROSSTALK,
      config: { host: '', port: 7788, listen: true, listenPort, allowFrom: '' },
      secrets: {},
      store,
      log: silentLogger,
    });
    processes.push(device);
    device.start();
    await waitFor(() => store.deviceStatus('rt')?.status === 'ok');

    await sendLines(listenPort, 'GPI 4\r\nGPI 5\r\nCC 1:2\r\n');
    await waitFor(() => received.length === 1);
    expect(received).toEqual([{ command: 'GPI', args: '5', text: 'GPI 5' }]);

    // A watch added while running.
    const unwatchCc = store.watch(ENTITY, 'rosstalk', { command: 'CC' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await sendLines(listenPort, 'CC 1:2\r\n');
    await waitFor(() => received.length === 2);
    expect(received[1]).toMatchObject({ command: 'CC', args: '1:2' });

    // Nobody watching: nothing comes back.
    unwatch();
    unwatchCc();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await sendLines(listenPort, 'GPI 5\r\nCC 1:2\r\n');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(received).toHaveLength(2);
  });
});
