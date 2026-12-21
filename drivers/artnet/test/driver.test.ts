/**
 * The Art-Net driver against plain UDP sockets on localhost standing in for a node and a
 * console. Ports are injected because Art-Net's 6454 may be taken on the test machine.
 *
 * What these fakes can't prove: that real consoles (ONYX, grandMA, ETC) and nodes accept our
 * ArtPollReply and ArtDmx, that broadcast works on the venue network, and how a console behaves
 * when two programs on one host listen on 6454. Only real equipment shows that.
 */
import dgram from 'node:dgram';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  DriverContext,
  DriverInstance,
  EventSubscription,
  LocalCommand,
} from '@enlighten/core';
import { createArtNetDriver } from '../src/index.ts';
import { decodeArtDmx, encodeArtDmx, opcodeOf, type ArtDmx } from '../src/protocol.ts';

function recordingContext() {
  const record = {
    events: [] as Record<string, unknown>[],
    statuses: [] as string[],
    lost: [] as string[],
  };
  const ctx: DriverContext = {
    deviceId: 'artnet',
    log: () => {},
    updateStatus: (status, message) =>
      record.statuses.push(message ? `${status}: ${message}` : status),
    setEntities: () => {},
    updateState: () => {},
    setEntityAvailability: () => {},
    publishTelemetry: () => {},
    emitEvent: (_key, _capability, event) => record.events.push(event as Record<string, unknown>),
    connectionLost: (reason) => record.lost.push(reason),
  };
  return { ctx, record };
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A UDP socket on a free localhost port that records what it receives. */
async function openSocket() {
  const socket = dgram.createSocket('udp4');
  const packets: Buffer[] = [];
  socket.on('message', (packet) => packets.push(packet));
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  return { socket, packets, port: socket.address().port };
}

async function freePort(): Promise<number> {
  const { socket, port } = await openSocket();
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return port;
}

const set = (params: Record<string, unknown>) =>
  ({ entity: 'dmx', capability: 'dmx', action: 'set', params }) as LocalCommand;

const watch = (...filters: Record<string, unknown>[]): EventSubscription[] => [
  { key: 'dmx', capability: 'dmx', filters },
];

describe('Art-Net driver', () => {
  let node: Awaited<ReturnType<typeof openSocket>>; // receives what the driver sends
  let console_: Awaited<ReturnType<typeof openSocket>>; // sends DMX and ArtPoll to the driver
  let listenPort: number;
  let driver: DriverInstance;
  let record: ReturnType<typeof recordingContext>['record'];

  async function start(config: Record<string, string | number | boolean> = {}) {
    const recording = recordingContext();
    record = recording.record;
    driver = createArtNetDriver({
      listenPort,
      sendPort: node.port,
      pollReplyPort: console_.port,
    }).create(recording.ctx);
    await driver.init(
      {
        target: '127.0.0.1',
        universe: 0,
        listen: true,
        bind: '',
        refresh: 1,
        name: 'Test',
        ...config,
      },
      {},
    );
  }

  const frames = (): ArtDmx[] =>
    node.packets.map((p) => decodeArtDmx(p)).filter((d): d is ArtDmx => d !== undefined);

  const sendFrame = (universe: number, values: Record<number, number>) => {
    const data = new Uint8Array(512);
    for (const [channel, value] of Object.entries(values)) data[Number(channel) - 1] = value;
    console_.socket.send(
      encodeArtDmx({ sequence: 1, physical: 0, universe, data }),
      listenPort,
      '127.0.0.1',
    );
  };

  beforeEach(async () => {
    node = await openSocket();
    console_ = await openSocket();
    listenPort = await freePort();
  });

  afterEach(async () => {
    await driver?.destroy();
    node.socket.close();
    console_.socket.close();
  });

  it('sends a set value in an ArtDmx frame', async () => {
    await start({ universe: 3 });
    await driver.handleCommand(set({ channel: 10, value: 255 }));
    await eventually(() => expect(frames().length).toBeGreaterThan(0));
    const frame = frames().at(-1)!;
    expect(frame.universe).toBe(3);
    expect(frame.data.length).toBe(512);
    expect(frame.data[9]).toBe(255);
    expect(frame.data[8]).toBe(0);
  });

  it('sets consecutive channels and other universes', async () => {
    await start();
    await driver.handleCommand(set({ universe: 7, channel: 510, values: [1, 2, 3] }));
    await eventually(() => expect(frames().some((f) => f.universe === 7)).toBe(true));
    const frame = frames().find((f) => f.universe === 7)!;
    expect([...frame.data.subarray(509, 512)]).toEqual([1, 2, 3]);
  });

  it('fades through intermediate values to the target', async () => {
    await start();
    await driver.handleCommand(set({ channel: 1, value: 200, fade: 0.3 }));
    await eventually(() => expect(frames().at(-1)?.data[0]).toBe(200));
    const values = frames().map((f) => f.data[0]!);
    const between = values.filter((v) => v > 0 && v < 200);
    expect(between.length).toBeGreaterThan(3);
    // Rising, never overshooting.
    expect([...values].sort((a, b) => a - b)).toEqual(values);
  });

  it('a new value replaces a running fade', async () => {
    await start();
    await driver.handleCommand(set({ channel: 1, value: 255, fade: 5 }));
    await sleep(100);
    await driver.handleCommand(set({ channel: 1, value: 10 }));
    await sleep(200);
    expect(frames().at(-1)?.data[0]).toBe(10);
  });

  it('blacks out a universe', async () => {
    await start();
    await driver.handleCommand(set({ channel: 1, values: [9, 9, 9] }));
    await driver.handleCommand({
      entity: 'dmx',
      capability: 'dmx',
      action: 'blackout',
      params: {},
    });
    await sleep(100);
    expect([...frames().at(-1)!.data.subarray(0, 3)]).toEqual([0, 0, 0]);
  });

  it('resends as keep-alive when nothing changes', async () => {
    await start({ refresh: 0.2 });
    await driver.handleCommand(set({ channel: 1, value: 5 }));
    await eventually(() => expect(frames().length).toBe(1));
    await eventually(() => expect(frames().length).toBeGreaterThanOrEqual(3), 1_500);
    expect(frames().every((f) => f.data[0] === 5)).toBe(true);
  });

  it('refuses to send without an address', async () => {
    await start({ target: '' });
    await expect(driver.handleCommand(set({ channel: 1, value: 5 }))).rejects.toMatchObject({
      code: 'unavailable',
    });
  });

  it('reports a bad address', async () => {
    await expect(start({ target: 'nope' })).rejects.toThrow(/IPv4/);
    expect(record.statuses.at(-1)).toMatch(/^bad_config/);
  });

  it('reports watched channels only, and only when they change', async () => {
    await start();
    driver.subscriptionsChanged!(watch({ channel: [5, 7] }));
    sendFrame(0, { 5: 0, 6: 0 }); // the first frame is a baseline
    await sleep(50);
    expect(record.events).toEqual([]);
    sendFrame(0, { 5: 100, 6: 50 });
    await eventually(() =>
      expect(record.events).toEqual([{ universe: 0, channel: 5, value: 100, previous: 0 }]),
    );
    sendFrame(0, { 5: 100, 6: 80 }); // nothing watched changed
    sendFrame(0, { 5: 100, 7: 1 });
    await eventually(() => expect(record.events).toHaveLength(2));
    expect(record.events[1]).toEqual({ universe: 0, channel: 7, value: 1, previous: 0 });
  });

  it('honours a universe in the filter', async () => {
    await start();
    driver.subscriptionsChanged!(watch({ universe: 2, channel: 1 }));
    sendFrame(1, { 1: 0 });
    sendFrame(2, { 1: 0 });
    await sleep(50);
    sendFrame(1, { 1: 99 });
    sendFrame(2, { 1: 42 });
    await eventually(() =>
      expect(record.events).toEqual([{ universe: 2, channel: 1, value: 42, previous: 0 }]),
    );
  });

  it('stops reporting a channel nobody watches any more', async () => {
    await start();
    driver.subscriptionsChanged!(watch({ channel: 1 }));
    sendFrame(0, { 1: 0 });
    await sleep(30);
    driver.subscriptionsChanged!([]);
    sendFrame(0, { 1: 50 });
    await sleep(50);
    expect(record.events).toEqual([]);
  });

  it('answers ArtPoll with an ArtPollReply announcing watched universes', async () => {
    await start({ name: 'Booth' });
    driver.subscriptionsChanged!(watch({ universe: 5, channel: 1 }));
    const poll = Buffer.from([...Buffer.from('Art-Net\0', 'latin1'), 0x00, 0x20, 0x00, 0x0e, 0, 0]);
    console_.socket.send(poll, listenPort, '127.0.0.1');
    await eventually(() => expect(console_.packets.some((p) => opcodeOf(p) === 0x2100)).toBe(true));
    const reply = console_.packets.find((p) => opcodeOf(p) === 0x2100)!;
    expect(reply.length).toBe(239);
    expect(reply.toString('latin1', 26, 31)).toBe('Booth');
    // Universes 0 (the device's) and 5 share net 0, subnet 0: one reply with two ports.
    expect(reply.readUInt16BE(172)).toBe(2);
    expect([...reply.subarray(190, 192)]).toEqual([0, 5]);
  });
});
