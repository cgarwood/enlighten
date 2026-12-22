import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clockValueAt, type DriverContext, type DriverInstance } from '@enlighten/core';
import simulator, { positionToDb } from './index.ts';

function fakeContext() {
  const state = new Map<string, unknown>();
  let entities: { key: string }[] = [];
  const telemetry: string[] = [];
  const ctx: DriverContext = {
    deviceId: 'sim',
    log: () => {},
    updateStatus: () => {},
    setEntities: (list) => (entities = list),
    updateState: (key, capability, value) => state.set(`${key}.${capability}`, value),
    setEntityAvailability: () => {},
    publishTelemetry: (key) => telemetry.push(key),
    emitEvent: () => {},
    saveConfig: () => {},
    connectionLost: () => {},
  };
  return { ctx, state, entities: () => entities, telemetry };
}

describe('simulator driver', () => {
  let fake: ReturnType<typeof fakeContext>;
  let driver: DriverInstance;

  beforeEach(() => {
    vi.useFakeTimers();
    fake = fakeContext();
    driver = simulator.create(fake.ctx);
  });

  afterEach(async () => {
    await driver.destroy();
    vi.useRealTimers();
  });

  it('declares channels, a switcher, a projector and a countdown with initial state', async () => {
    await driver.init(
      { channels: 2, sources: 3, latencyMs: 100, meters: true, offline: false },
      {},
    );
    expect(fake.entities().map((e) => e.key)).toEqual([
      'ch1',
      'ch2',
      'switcher',
      'projector',
      'countdown',
    ]);
    expect(fake.state.get('ch1.level')).toEqual({ value: 0.75, db: 0 });
    expect(fake.state.get('switcher.source-select')).toMatchObject({
      selected: 'src1',
      options: [
        { id: 'src1', label: 'ProPresenter' },
        { id: 'src2', label: 'Camera 1' },
        { id: 'src3', label: 'Camera 2' },
      ],
    });
    expect(fake.state.get('projector.power')).toEqual({ state: 'off' });

    await vi.advanceTimersByTimeAsync(50);
    expect(fake.telemetry).toContain('ch1');
  });

  it('confirms changes only after the configured latency', async () => {
    await driver.init({ channels: 1, latencyMs: 100 }, {});
    await driver.handleCommand({ entity: 'ch1', capability: 'mute', action: 'toggle', params: {} });
    expect(fake.state.get('ch1.mute')).toEqual({ muted: false });
    await vi.advanceTimersByTimeAsync(100);
    expect(fake.state.get('ch1.mute')).toEqual({ muted: true });
  });

  it('passes the projector through turning-on before on', async () => {
    await driver.init({ latencyMs: 0 }, {});
    await driver.handleCommand({
      entity: 'projector',
      capability: 'power',
      action: 'set',
      params: { state: 'on' },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.state.get('projector.power')).toEqual({ state: 'turning-on' });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fake.state.get('projector.power')).toEqual({ state: 'on' });
  });

  it('runs the countdown as a reference point and flags overrun at zero', async () => {
    await driver.init({ latencyMs: 0 }, {});
    await driver.handleCommand({
      entity: 'countdown',
      capability: 'clock',
      action: 'setDuration',
      params: { ms: 2_000 },
    });
    await driver.handleCommand({
      entity: 'countdown',
      capability: 'clock',
      action: 'start',
      params: {},
    });
    await vi.advanceTimersByTimeAsync(0);
    const running = fake.state.get('countdown.clock') as Parameters<typeof clockValueAt>[0];
    expect(running).toMatchObject({ kind: 'countdown', ms: 2_000, rate: -1 });
    expect(clockValueAt(running, running.at + 500)).toBe(1_500);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(fake.state.get('countdown.clock')).toMatchObject({ ms: 0, overrun: true, rate: -1 });
  });

  it('refuses to connect when simulating an unreachable device', async () => {
    await expect(driver.init({ offline: true }, {})).rejects.toThrow('switched off');
  });

  it('rejects an unknown source', async () => {
    await driver.init({ sources: 2, latencyMs: 0 }, {});
    await expect(
      driver.handleCommand({
        entity: 'switcher',
        capability: 'source-select',
        action: 'select',
        params: { option: 'src9' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_params' });
  });

  it('maps fader positions to dB', () => {
    expect(positionToDb(0)).toBe(-90);
    expect(positionToDb(0.75)).toBe(0);
    expect(positionToDb(1)).toBe(5);
  });
});
