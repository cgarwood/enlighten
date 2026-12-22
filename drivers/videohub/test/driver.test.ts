import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  Availability,
  DriverContext,
  DriverInstance,
  LocalEntityDefinition,
} from '@enlighten/core';
import { createVideohubDriver } from '../src/index.ts';
import { FakeVideohub } from './fake-videohub.ts';

function recordingContext() {
  const record = {
    entities: [] as LocalEntityDefinition[],
    state: new Map<string, unknown>(),
    availability: new Map<string, Availability>(),
    statuses: [] as string[],
    lost: [] as string[],
  };
  const ctx: DriverContext = {
    deviceId: 'vh',
    log: () => {},
    updateStatus: (status, message) =>
      record.statuses.push(message ? `${status}: ${message}` : status),
    setEntities: (entities) => (record.entities = entities),
    updateState: (key, _capability, state) => record.state.set(key, state),
    setEntityAvailability: (key, availability) => record.availability.set(key, availability),
    publishTelemetry: () => {},
    emitEvent: () => {},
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

const select = (output: number, input: number) =>
  ({
    entity: `out-${output}`,
    capability: 'source-select',
    action: 'select',
    params: { option: `in-${input}` },
  }) as const;

describe('Videohub driver against a fake router', () => {
  let hub: FakeVideohub;
  let port: number;
  let driver: DriverInstance;
  let record: ReturnType<typeof recordingContext>['record'];

  const connect = async (timings = {}) => {
    const { ctx, record: r } = recordingContext();
    record = r;
    driver = createVideohubDriver({
      connectTimeoutMs: 1_000,
      replyTimeoutMs: 300,
      ...timings,
    }).create(ctx);
    await driver.init({ host: '127.0.0.1', port }, {});
  };

  beforeEach(async () => {
    hub = new FakeVideohub({ routes: [0, 1, 2], locks: ['U', 'U', 'L'] });
    port = await hub.listen();
  });

  afterEach(async () => {
    await driver?.destroy();
    await hub.close();
  });

  it('exposes each output as a source picker over the labelled inputs', async () => {
    await connect();
    expect(record.entities.map((e) => [e.key, e.name])).toEqual([
      ['out-1', 'Side screens'],
      ['out-2', 'LED wall'],
      ['out-3', 'Stream'],
    ]);
    expect(record.state.get('out-2')).toEqual({
      selected: 'in-2',
      options: [
        { id: 'in-1', label: 'ProPresenter' },
        { id: 'in-2', label: 'Camera 1' },
        { id: 'in-3', label: 'Camera 2' },
        { id: 'in-4', label: 'Camera 3' },
      ],
    });
  });

  it('routes an input and confirms it from the router’s update, not the command', async () => {
    await connect();
    await driver.handleCommand(select(1, 4));
    expect(hub.received.at(-1)).toBe('VIDEO OUTPUT ROUTING:\n0 3');
    await eventually(() => expect(record.state.get('out-1')).toMatchObject({ selected: 'in-4' }));
  });

  it('follows changes made by other clients', async () => {
    await connect();
    hub.broadcast('VIDEO OUTPUT ROUTING', ['1 3']);
    hub.broadcast('INPUT LABELS', ['3 Pastor cam']);
    await eventually(() => {
      expect(record.state.get('out-2')).toMatchObject({ selected: 'in-4' });
      expect(record.state.get('out-1')).toMatchObject({
        options: expect.arrayContaining([{ id: 'in-4', label: 'Pastor cam' }]),
      });
    });

    hub.broadcast('OUTPUT LABELS', ['0 Lobby TVs']);
    await eventually(() => expect(record.entities[0]?.name).toBe('Lobby TVs'));
  });

  it('marks outputs locked by another client unavailable, and refuses to route them', async () => {
    await connect();
    expect(record.availability.get('out-3')).toEqual({
      online: false,
      reason: 'Locked on the router by another user',
    });
    await expect(driver.handleCommand(select(3, 1))).rejects.toMatchObject({ code: 'unavailable' });

    hub.broadcast('VIDEO OUTPUT LOCKS', ['2 U']);
    await eventually(() => expect(record.availability.get('out-3')).toEqual({ online: true }));
  });

  it('is disconnected while the server has no router, and recovers when it is back', async () => {
    await connect();
    hub.broadcast('VIDEOHUB DEVICE', ['Device present: false']);
    await eventually(() => expect(record.statuses.at(-1)).toMatch(/^disconnected: No router/));
    hub.broadcast('VIDEOHUB DEVICE', [
      'Device present: true',
      'Video inputs: 4',
      'Video outputs: 3',
    ]);
    await eventually(() => expect(record.statuses.at(-1)).toBe('ok'));
  });

  it('reports a NAK as a device error', async () => {
    await connect();
    hub.refuseChanges = true;
    await expect(driver.handleCommand(select(1, 2))).rejects.toMatchObject({
      code: 'device_error',
      message: 'The router refused the change (NAK)',
    });
  });

  it('rejects outputs and inputs the router does not have', async () => {
    await connect();
    await expect(driver.handleCommand(select(9, 1))).rejects.toMatchObject({
      code: 'unknown_entity',
    });
    await expect(driver.handleCommand(select(1, 9))).rejects.toMatchObject({
      code: 'invalid_params',
    });
  });

  it('times out a command the router never answers', async () => {
    await connect();
    hub.silent = true;
    await expect(driver.handleCommand(select(1, 2))).rejects.toMatchObject({ code: 'timeout' });
  });

  it('reports the lost connection when the router drops it', async () => {
    await connect();
    hub.disconnectAll();
    await eventually(() => expect(record.lost).toEqual(['The router closed the connection']));
  });

  it('reports a router that stops answering pings', async () => {
    await connect({ pingIntervalMs: 50 });
    hub.silent = true;
    await eventually(() => expect(record.lost).toEqual(['The router stopped answering']));
  });

  it('fails to connect when nothing is listening', async () => {
    await hub.close();
    hub = new FakeVideohub();
    await expect(connect()).rejects.toThrow();
  });
});
