/**
 * The RossTalk driver against local TCP peers: a fake device that records what it is sent,
 * and a client that sends commands to the driver's listener.
 *
 * What these can't prove: that a given Ross device accepts commands on a connection it keeps
 * open, or how it frames lines. They follow RossTalk's documentation (one command per line,
 * CR LF); try a real Carbonite or XPression before relying on it in a service.
 */
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { DriverContext, DriverInstance, LocalCommand } from '@enlighten/core';
import { createRossTalkDriver } from '../src/index.ts';

function recordingContext() {
  const record = {
    events: [] as unknown[],
    state: new Map<string, unknown>(),
    statuses: [] as string[],
  };
  const ctx: DriverContext = {
    deviceId: 'rt',
    log: () => {},
    updateStatus: (status, message) =>
      record.statuses.push(message ? `${status}: ${message}` : status),
    setEntities: () => {},
    updateState: (key, _capability, state) => record.state.set(key, state),
    setEntityAvailability: () => {},
    publishTelemetry: () => {},
    emitEvent: (_key, _capability, event) => record.events.push(event),
    connectionLost: () => {},
  };
  return { ctx, record };
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function eventually(check: () => void, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

const send = (command: string): LocalCommand => ({
  entity: 'rosstalk',
  capability: 'rosstalk',
  action: 'send',
  params: { command },
});

describe('RossTalk driver', () => {
  let driver: DriverInstance | undefined;
  let device: net.Server | undefined;

  afterEach(async () => {
    await driver?.destroy();
    driver = undefined;
    device?.close();
    device = undefined;
  });

  it('sends commands to the device over one connection', async () => {
    const received: string[] = [];
    let connections = 0;
    device = net.createServer((socket) => {
      connections++;
      socket.setEncoding('latin1');
      socket.on('data', (chunk: string) => received.push(chunk));
    });
    await new Promise<void>((resolve) => device!.listen(0, '127.0.0.1', resolve));
    const { port } = device.address() as net.AddressInfo;

    const { ctx } = recordingContext();
    driver = createRossTalkDriver(ctx);
    await driver.init(
      { host: '127.0.0.1', port, listen: false, listenPort: 7788, allowFrom: '' },
      {},
    );
    await driver.handleCommand(send('GPI 5'));
    await driver.handleCommand(send('CC 2:7'));

    await eventually(() => expect(received.join('')).toBe('GPI 5\r\nCC 2:7\r\n'));
    expect(connections).toBe(1);
  });

  it('reports a device it cannot reach on the command, not by disconnecting', async () => {
    const port = await freePort();
    const { ctx, record } = recordingContext();
    driver = createRossTalkDriver(ctx);
    await driver.init(
      { host: '127.0.0.1', port, listen: false, listenPort: 7788, allowFrom: '' },
      {},
    );
    await expect(driver.handleCommand(send('GPI 1'))).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(record.statuses.at(-1)).toMatch(/^unknown_warning: Can't reach 127\.0\.0\.1/);
  });

  it('turns received lines into events', async () => {
    const listenPort = await freePort();
    const { ctx, record } = recordingContext();
    driver = createRossTalkDriver(ctx);
    await driver.init({ host: '', port: 7788, listen: true, listenPort, allowFrom: '' }, {});
    expect(record.statuses.at(-1)).toBe(`ok: Listening on port ${listenPort}`);

    const client = net.connect(listenPort, '127.0.0.1');
    await new Promise((resolve) => client.once('connect', resolve));
    client.write('gpi 5\r\nCC 2:7\r\n');
    // A sender that closes without a final line break.
    client.end('MEM 3');

    await eventually(() =>
      expect(record.events).toEqual([
        { command: 'GPI', args: '5', text: 'GPI 5' },
        { command: 'CC', args: '2:7', text: 'CC 2:7' },
        { command: 'MEM', args: '3', text: 'MEM 3' },
      ]),
    );
    await eventually(() =>
      expect(record.state.get('last-message')).toMatchObject({ value: 'MEM 3 (from 127.0.0.1)' }),
    );
  });

  it('refuses senders that are not allowed', async () => {
    const listenPort = await freePort();
    const { ctx, record } = recordingContext();
    driver = createRossTalkDriver(ctx);
    await driver.init(
      { host: '', port: 7788, listen: true, listenPort, allowFrom: '10.9.9.9' },
      {},
    );
    const client = net.connect(listenPort, '127.0.0.1');
    client.on('error', () => {});
    await new Promise((resolve) => client.once('connect', resolve));
    client.write('GPI 1\r\n');
    await new Promise((resolve) => client.once('close', resolve));
    expect(record.events).toEqual([]);
  });

  it('needs something to do', async () => {
    const { ctx, record } = recordingContext();
    driver = createRossTalkDriver(ctx);
    await expect(
      driver.init({ host: '', port: 7788, listen: false, listenPort: 7788, allowFrom: '' }, {}),
    ).rejects.toThrow(/Nothing to do/);
    expect(record.statuses.at(-1)).toMatch(/^bad_config/);
  });

  it('says when its port is taken', async () => {
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, resolve));
    const { port } = blocker.address() as net.AddressInfo;
    const { ctx } = recordingContext();
    driver = createRossTalkDriver(ctx);
    try {
      await expect(
        driver.init({ host: '', port: 7788, listen: true, listenPort: port, allowFrom: '' }, {}),
      ).rejects.toThrow(/already in use/);
    } finally {
      blocker.close();
    }
  });
});
