/**
 * The dLive driver against a fake MixRack (see fake-mixrack.ts for what a fake can't prove).
 * Base MIDI channel 12 throughout: inputs on MIDI channel 12 (0B), DCAs and mute groups on 16
 * (0F).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DriverContext, DriverInstance, LocalEntityDefinition } from '@enlighten/core';
import { createDliveDriver } from '../src/index.ts';
import { FakeMixRack } from './fake-mixrack.ts';

function recordingContext() {
  const record = {
    entities: [] as LocalEntityDefinition[],
    state: new Map<string, unknown>(),
    statuses: [] as string[],
    lost: [] as string[],
  };
  const ctx: DriverContext = {
    deviceId: 'dlive',
    log: () => {},
    updateStatus: (status, message) =>
      record.statuses.push(message ? `${status}: ${message}` : status),
    setEntities: (entities) => (record.entities = entities),
    updateState: (key, capability, state) => record.state.set(`${key}/${capability}`, state),
    setEntityAvailability: () => {},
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

describe('dLive driver against a fake MixRack', () => {
  let rack: FakeMixRack;
  let port: number;
  let driver: DriverInstance;
  let record: ReturnType<typeof recordingContext>['record'];

  const connect = async (config: Record<string, unknown> = {}, timings = {}) => {
    const { ctx, record: r } = recordingContext();
    record = r;
    driver = createDliveDriver({
      connectTimeoutMs: 1_000,
      firstReplyTimeoutMs: 500,
      confirmDelayMs: 10,
      sceneSettleMs: 20,
      pollMs: 60_000,
      ...timings,
    }).create(ctx);
    await driver.init(
      {
        host: '127.0.0.1',
        port,
        midiChannel: 12,
        inputs: '1-3',
        dcas: '1',
        mains: '',
        muteGroups: '2',
        scenes: '1=Service default; 12=Walk-in',
        ...config,
      },
      {},
    );
  };

  beforeEach(async () => {
    rack = new FakeMixRack();
    Object.assign(rack.channel('11:0'), { name: 'VIP1', fader: 107, muted: false });
    Object.assign(rack.channel('11:1'), { name: 'VIP2', fader: 0, muted: true });
    Object.assign(rack.channel('11:2'), { name: '', fader: 87, muted: false });
    Object.assign(rack.channel('15:54'), { name: 'Band', fader: 127, muted: false });
    port = await rack.listen();
  });

  afterEach(async () => {
    await driver?.destroy();
    await rack.close();
  });

  it('lists the configured channels, named from the desk, and the scenes', async () => {
    await connect();
    await eventually(() =>
      expect(record.entities.map((e) => [e.key, e.name, Object.keys(e.capabilities)])).toEqual([
        ['ip-1', 'VIP1', ['level', 'mute']],
        ['ip-2', 'VIP2', ['level', 'mute']],
        ['ip-3', 'Input 3', ['level', 'mute']],
        ['dca-1', 'Band', ['level', 'mute']],
        ['mute-group-2', 'Mute group 2', ['mute']],
        ['scene', 'Scene', ['source-select']],
      ]),
    );
  });

  it('reads every fader and mute on connect, with dB', async () => {
    await connect();
    await eventually(() => {
      expect(record.state.get('ip-1/level')).toEqual({ value: 107 / 127, db: 0 });
      expect(record.state.get('ip-1/mute')).toEqual({ muted: false });
      expect(record.state.get('ip-2/level')).toEqual({ value: 0 });
      expect(record.state.get('ip-2/mute')).toEqual({ muted: true });
      expect(record.state.get('ip-3/level')).toEqual({ value: 87 / 127, db: -10 });
      expect(record.state.get('dca-1/level')).toEqual({ value: 1, db: 10 });
      expect(record.state.get('mute-group-2/mute')).toEqual({ muted: false });
    });
    expect(record.state.get('scene/source-select')).toEqual({
      selected: null,
      options: [
        { id: 'scene-1', label: 'Service default' },
        { id: 'scene-12', label: 'Walk-in' },
      ],
    });
  });

  it('moves a fader and confirms it by reading it back', async () => {
    await connect();
    await eventually(() => expect(record.state.get('ip-1/level')).toBeDefined());
    await driver.handleCommand({
      entity: 'ip-1',
      capability: 'level',
      action: 'set',
      params: { value: 97 / 127 },
    });
    await eventually(() =>
      expect(rack.received).toEqual(expect.arrayContaining(['bb6300', 'bb6217', 'bb0661'])),
    );
    await eventually(() =>
      expect(record.state.get('ip-1/level')).toEqual({ value: 97 / 127, db: -5 }),
    );
  });

  it('mutes, toggles, and confirms by reading back', async () => {
    await connect();
    await eventually(() => expect(record.state.get('ip-2/mute')).toEqual({ muted: true }));
    await driver.handleCommand({
      entity: 'ip-2',
      capability: 'mute',
      action: 'toggle',
      params: {},
    });
    await eventually(() => expect(rack.received).toContain('9b013f'));
    await eventually(() => expect(record.state.get('ip-2/mute')).toEqual({ muted: false }));

    await driver.handleCommand({
      entity: 'mute-group-2',
      capability: 'mute',
      action: 'set',
      params: { muted: true },
    });
    await eventually(() => expect(rack.received).toContain('9f4f7f'));
    await eventually(() => expect(record.state.get('mute-group-2/mute')).toEqual({ muted: true }));
  });

  it('recalls a listed scene and re-reads the channels it changed', async () => {
    rack.scenes.set(12, [['11:0', { muted: true, fader: 67 }]]);
    await connect();
    await driver.handleCommand({
      entity: 'scene',
      capability: 'source-select',
      action: 'select',
      params: { option: 'scene-12' },
    });
    await eventually(() => expect(rack.recalledScenes).toEqual([12]));
    expect(record.state.get('scene/source-select')).toMatchObject({ selected: 'scene-12' });
    await eventually(() => {
      expect(record.state.get('ip-1/mute')).toEqual({ muted: true });
      expect(record.state.get('ip-1/level')).toEqual({ value: 67 / 127, db: -20 });
    });
  });

  it('refuses a scene that is not in the list', async () => {
    await connect();
    await expect(
      driver.handleCommand({
        entity: 'scene',
        capability: 'source-select',
        action: 'select',
        params: { option: 'scene-2' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_params' });
    expect(rack.recalledScenes).toEqual([]);
  });

  it('follows changes made on the Surface, and scenes recalled there', async () => {
    rack.scenes.set(130, [['11:2', { muted: true }]]);
    await connect();
    await eventually(() => expect(record.state.get('ip-3/mute')).toBeDefined());
    rack.surfaceChange('11:0', { fader: 77 });
    rack.surfaceChange('15:54', { muted: true });
    await eventually(() => {
      expect(record.state.get('ip-1/level')).toEqual({ value: 77 / 127, db: -15 });
      expect(record.state.get('dca-1/mute')).toEqual({ muted: true });
    });

    rack.surfaceRecall(130, 11);
    await eventually(() => {
      // Not in the configured list, so it is added to the options as "Scene 130".
      expect(record.state.get('scene/source-select')).toMatchObject({
        selected: 'scene-130',
        options: expect.arrayContaining([{ id: 'scene-130', label: 'Scene 130' }]),
      });
      expect(record.state.get('ip-3/mute')).toEqual({ muted: true });
    });
  });

  it('picks up a renamed channel on the next name poll', async () => {
    await connect({}, { pollMs: 30, namePollEvery: 1 });
    rack.channel('11:2').name = 'Headset';
    await eventually(() => expect(record.entities[2]?.name).toBe('Headset'));
  });

  it('has no scene entity when no scenes are listed', async () => {
    await connect({ scenes: '' });
    expect(record.entities.some((e) => e.key === 'scene')).toBe(false);
  });

  it('refuses a fader on a mute group and unknown entities', async () => {
    await connect();
    await expect(
      driver.handleCommand({
        entity: 'mute-group-2',
        capability: 'level',
        action: 'set',
        params: { value: 0.5 },
      }),
    ).rejects.toMatchObject({ code: 'unsupported' });
    await expect(
      driver.handleCommand({ entity: 'ip-9', capability: 'mute', action: 'toggle', params: {} }),
    ).rejects.toMatchObject({ code: 'unknown_entity' });
  });

  it('fails to connect when nothing answers MIDI queries', async () => {
    rack.silent = true;
    await expect(connect()).rejects.toThrow(/did not answer MIDI queries/);
  });

  it('reports bad config without connecting', async () => {
    await expect(connect({ dcas: '30' })).rejects.toThrow(/DCAs: "30" must be within 1-24/);
    expect(record.statuses).toEqual([expect.stringMatching(/^bad_config/)]);
  });

  it('asks to reconnect when the MixRack stops answering', async () => {
    await connect({}, { pollMs: 20, staleMs: 100 });
    rack.silent = true;
    await eventually(() => expect(record.lost).toEqual(['The MixRack stopped answering']));
  });

  it('asks to reconnect when the MixRack drops the connection', async () => {
    await connect();
    rack.disconnectAll();
    await eventually(() => expect(record.lost).toEqual(['The MixRack closed the connection']));
  });
});
