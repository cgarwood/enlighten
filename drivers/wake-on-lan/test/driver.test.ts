/**
 * The Wake-on-LAN driver against a local UDP listener (standing in for the network card) and
 * local TCP ports (standing in for the computer).
 *
 * What these can't prove: that a given computer wakes. That depends on its BIOS/UEFI and
 * network card settings, on Windows' fast start-up being off, and on the switch passing
 * broadcasts; check each machine once by hand.
 */
import dgram from 'node:dgram';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { DriverContext, DriverInstance, LocalCommand } from '@enlighten/core';
import { createWakeOnLanDriver } from '../src/index.ts';
import { magicPacket, parseMac, parsePorts, probePort } from '../src/protocol.ts';

function recordingContext() {
  const record = { power: [] as string[], statuses: [] as string[] };
  const ctx: DriverContext = {
    deviceId: 'pc',
    log: () => {},
    updateStatus: (status, message) =>
      record.statuses.push(message ? `${status}: ${message}` : status),
    setEntities: () => {},
    updateState: (_key, _capability, state) =>
      record.power.push((state as { state: string }).state),
    setEntityAvailability: () => {},
    publishTelemetry: () => {},
    emitEvent: () => {},
    connectionLost: () => {},
  };
  return { ctx, record };
}

async function eventually(check: () => void, timeoutMs = 3_000): Promise<void> {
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

/** A TCP port on 127.0.0.1 that nothing listens on (so connections are refused). */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const powerOn: LocalCommand = {
  entity: 'power',
  capability: 'power',
  action: 'set',
  params: { state: 'on' },
};

describe('Wake-on-LAN helpers', () => {
  it('reads MAC addresses written in the usual ways', () => {
    const bytes = [0x3c, 0x7c, 0x3f, 0x12, 0x34, 0x56];
    for (const text of ['3C:7C:3F:12:34:56', '3c-7c-3f-12-34-56', '3c7c3f123456']) {
      expect([...parseMac(text)!]).toEqual(bytes);
    }
    expect(parseMac('3C:7C:3F:12:34')).toBeUndefined();
  });

  it('builds a magic packet: six FF bytes, then the MAC sixteen times', () => {
    const packet = magicPacket(parseMac('01:02:03:04:05:06')!);
    expect(packet.length).toBe(102);
    expect([...packet.subarray(0, 6)]).toEqual([255, 255, 255, 255, 255, 255]);
    expect([...packet.subarray(96)]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('reads a port list', () => {
    expect(parsePorts('445, 3389,22  x 70000')).toEqual([445, 3389, 22]);
  });

  it('counts a refused connection as the computer answering', async () => {
    expect(await probePort('127.0.0.1', await closedPort(), 500)).toBe(true);
    // TEST-NET-1: nothing answers.
    expect(await probePort('192.0.2.1', 9, 200)).toBe(false);
  });
});

describe('Wake-on-LAN driver', () => {
  let driver: DriverInstance | undefined;
  let card: dgram.Socket | undefined;

  afterEach(async () => {
    await driver?.destroy();
    driver = undefined;
    card?.close();
    card = undefined;
  });

  async function listenForPackets() {
    const packets: Buffer[] = [];
    card = dgram.createSocket('udp4');
    card.on('message', (message) => packets.push(message));
    await new Promise<void>((resolve) => card!.bind(0, '127.0.0.1', resolve));
    return { packets, port: card.address().port };
  }

  it('sends the magic packet and reports on once the computer answers', async () => {
    const { packets, port } = await listenForPackets();
    // The "computer" starts off: nothing answers on its address.
    let host = '192.0.2.1';
    const { ctx, record } = recordingContext();
    driver = createWakeOnLanDriver(ctx, { probeTimeoutMs: 100, startingPollMs: 50 });
    const config = () => ({
      mac: 'aa:bb:cc:dd:ee:ff',
      broadcast: '127.0.0.1',
      port,
      host,
      checkPorts: '9',
      pollInterval: 60,
      bootTimeout: 60,
    });
    await driver.init(config(), {});
    expect(record.power.at(-1)).toBe('off');

    await driver.handleCommand(powerOn);
    await eventually(() => expect(packets).toHaveLength(3));
    expect(packets[0]).toEqual(magicPacket(parseMac('aa:bb:cc:dd:ee:ff')!));
    expect(record.power.at(-1)).toBe('turning-on');

    // It boots: now its address answers. Re-init with a host that answers (127.0.0.1).
    await driver.destroy();
    host = '127.0.0.1';
    await driver.init({ ...config(), checkPorts: String(await closedPort()) }, {});
    expect(record.power.at(-1)).toBe('on');
  });

  it('gives up waiting after the boot timeout', async () => {
    const { port } = await listenForPackets();
    const { ctx, record } = recordingContext();
    driver = createWakeOnLanDriver(ctx, { probeTimeoutMs: 50, startingPollMs: 50 });
    await driver.init(
      {
        mac: 'aa:bb:cc:dd:ee:ff',
        broadcast: '127.0.0.1',
        port,
        host: '192.0.2.1',
        checkPorts: '9',
        pollInterval: 60,
        bootTimeout: 10,
      },
      {},
    );
    // Shorten the wait: the deadline is computed from bootTimeout, so fake the clock forward.
    const realNow = Date.now;
    try {
      await driver.handleCommand(powerOn);
      expect(record.power.at(-1)).toBe('turning-on');
      Date.now = () => realNow() + 11_000;
      await eventually(() => expect(record.power.at(-1)).toBe('off'));
    } finally {
      Date.now = realNow;
    }
  });

  it('cannot turn a computer off', async () => {
    const { ctx } = recordingContext();
    driver = createWakeOnLanDriver(ctx);
    await driver.init({ mac: 'aa:bb:cc:dd:ee:ff', broadcast: '127.0.0.1', port: 9, host: '' }, {});
    await expect(
      driver.handleCommand({ ...powerOn, params: { state: 'off' } }),
    ).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('shows power as unknown without an address to check', async () => {
    const { port } = await listenForPackets();
    const { ctx, record } = recordingContext();
    driver = createWakeOnLanDriver(ctx);
    await driver.init({ mac: 'aa:bb:cc:dd:ee:ff', broadcast: '127.0.0.1', port, host: '' }, {});
    await driver.handleCommand(powerOn);
    expect(record.power).toEqual(['unknown']);
  });

  it('rejects a bad MAC address', async () => {
    const { ctx, record } = recordingContext();
    driver = createWakeOnLanDriver(ctx);
    await expect(driver.init({ mac: 'nope' }, {})).rejects.toThrow(/MAC/);
    expect(record.statuses.at(-1)).toMatch(/^bad_config/);
  });
});
