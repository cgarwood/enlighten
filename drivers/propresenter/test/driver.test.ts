/**
 * The driver against a fake ProPresenter built from the same API document. This proves the
 * driver does what the document describes; whether ProPresenter does too needs the real thing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  ClockState,
  DriverContext,
  DriverInstance,
  LocalCommand,
  LocalEntityDefinition,
} from '@enlighten/core';
import { createProPresenterDriver } from '../src/index.ts';
import { FakeProPresenter } from './fake-propresenter.ts';

function recordingContext() {
  const record = {
    entities: [] as LocalEntityDefinition[],
    entityCalls: 0,
    state: new Map<string, unknown>(),
    statuses: [] as string[],
    logs: [] as string[],
    lost: [] as string[],
  };
  const ctx: DriverContext = {
    deviceId: 'pp',
    log: (level, message) => record.logs.push(`${level}: ${message}`),
    updateStatus: (status, message) =>
      record.statuses.push(message ? `${status}: ${message}` : status),
    setEntities: (entities) => {
      record.entities = entities;
      record.entityCalls++;
    },
    updateState: (key, capability, state) => record.state.set(`${key}/${capability}`, state),
    setEntityAvailability: () => {},
    publishTelemetry: () => {},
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

const command = (c: Omit<LocalCommand, 'params'> & { params?: object }) =>
  ({ params: {}, ...c }) as LocalCommand;

describe('ProPresenter driver against a fake ProPresenter', () => {
  let pp: FakeProPresenter;
  let port: number;
  let driver: DriverInstance;
  let record: ReturnType<typeof recordingContext>['record'];

  const connect = async (timings = {}) => {
    const { ctx, record: r } = recordingContext();
    record = r;
    driver = createProPresenterDriver({ requestTimeoutMs: 1_000, ...timings }).create(ctx);
    await driver.init({ host: '127.0.0.1', port }, {});
  };
  const state = (key: string) => record.state.get(key);
  const clock = (key: string) => record.state.get(`${key}/clock`) as ClockState | undefined;

  beforeEach(async () => {
    pp = new FakeProPresenter();
    port = await pp.listen();
  });

  afterEach(async () => {
    await driver?.destroy();
    await pp.close();
  });

  it('declares its entities once, from the lists ProPresenter has', async () => {
    await connect();
    expect(record.entityCalls).toBe(1);
    expect(record.entities.map((e) => e.key)).toEqual([
      'next',
      'previous',
      'presentation',
      'slide',
      'look',
      'audience-screens',
      'stage-screens',
      'media',
      'audio',
      'video-countdown',
      'timer-aaaa-1',
      'timer-bbbb-2',
      'clear-slide',
      'clear-media',
      'clear-audio',
      'clear-props',
      'clear-messages',
      'clear-announcements',
      'clear-video-input',
      'clear-group-group-1',
      'macro-macro-1',
    ]);
    expect(record.entities.find((e) => e.key === 'timer-aaaa-1')).toMatchObject({
      name: 'Countdown',
      capabilities: { clock: { controllable: true } },
    });
    expect(record.lost).toEqual([]);
    expect(record.logs.filter((l) => l.startsWith('warn'))).toEqual([]);
  });

  it('reports the initial state', async () => {
    await connect();
    expect(state('slide/status')).toEqual({
      value: 'Amazing Grace, how sweet the sound',
      severity: 'ok',
    });
    expect(state('presentation/status')).toEqual({
      value: 'Amazing Grace · slide 1',
      severity: 'ok',
    });
    expect(state('look/source-select')).toEqual({
      selected: 'LOOK-B',
      options: [
        { id: 'LOOK-A', label: 'Full' },
        { id: 'LOOK-B', label: 'Lower third' },
      ],
    });
    expect(state('audience-screens/power')).toEqual({ state: 'on' });
    expect(state('stage-screens/power')).toEqual({ state: 'off' });
    expect(state('media/transport')).toEqual({ state: 'playing' });
    expect(state('media/now-playing')).toEqual({ title: 'Walk-in loop' });
    expect(clock('media')).toMatchObject({
      kind: 'playhead',
      ms: 12_500,
      rate: 1,
      durationMs: 60_000,
    });
    expect(state('audio/transport')).toEqual({ state: 'paused' });
    expect(state('audio/now-playing')).toEqual({ title: 'Hymn', artist: 'Choir' });
    expect(clock('timer-aaaa-1')).toMatchObject({
      kind: 'countdown',
      ms: 300_000,
      rate: 0,
      durationMs: 300_000,
    });
    expect(clock('timer-bbbb-2')).toMatchObject({ kind: 'countup', ms: 10_000, rate: 1 });
    expect(clock('video-countdown')).toMatchObject({ kind: 'countdown', ms: 0, rate: 0 });
  });

  it('applies updates from the stream', async () => {
    await connect();
    pp.push('status/slide', { current: { text: 'I once was lost', notes: '', uuid: 'S2' } });
    pp.push('timers/current', [
      { id: { uuid: 'AAAA-1', name: 'Countdown', index: 0 }, time: '00:04:59', state: 'running' },
    ]);
    pp.push('status/stage_screens', true);
    pp.push('look/current', { id: { uuid: 'LIVE', name: 'Full', index: 0 }, screens: [] });
    pp.push('transport/presentation/current', {
      is_playing: false,
      uuid: 'M1',
      name: 'Walk-in loop',
      duration: 60,
    });
    await eventually(() => {
      expect(state('slide/status')).toEqual({ value: 'I once was lost', severity: 'ok' });
      expect(clock('timer-aaaa-1')).toMatchObject({ ms: 299_000, rate: -1 });
      expect(state('stage-screens/power')).toEqual({ state: 'on' });
      expect(state('look/source-select')).toMatchObject({ selected: 'LOOK-A' });
      expect(state('media/transport')).toEqual({ state: 'paused' });
      expect(clock('media')).toMatchObject({ rate: 0 });
    });
  });

  it('shows no current slide while the slide layer is cleared', async () => {
    await connect();
    const layers = pp.data.get('status/layers') as Record<string, boolean>;
    pp.push('status/layers', { ...layers, slide: false });
    await eventually(() => expect(state('slide/status')).toEqual({ value: '', severity: 'ok' }));
    pp.push('status/layers', { ...layers, slide: true });
    await eventually(() =>
      expect(state('slide/status')).toEqual({
        value: 'Amazing Grace, how sweet the sound',
        severity: 'ok',
      }),
    );
  });

  it('adds a timer created in ProPresenter', async () => {
    await connect();
    const timers = pp.data.get('timers') as unknown[];
    pp.data.set('timers/current', [
      { id: { uuid: 'CCCC-3', name: 'New', index: 2 }, time: '00:01:00', state: 'stopped' },
    ]);
    pp.push('timers', [
      ...timers,
      {
        id: { uuid: 'CCCC-3', name: 'New', index: 2 },
        allows_overrun: false,
        countdown: { duration: 60 },
      },
    ]);
    await eventually(() => {
      expect(record.entities.map((e) => e.key)).toContain('timer-cccc-3');
      expect(clock('timer-cccc-3')).toMatchObject({ ms: 60_000, rate: 0, durationMs: 60_000 });
    });
  });

  it('sends commands as the documented requests', async () => {
    await connect();
    pp.requests.length = 0;
    const run = (c: Parameters<typeof command>[0]) => driver.handleCommand(command(c));

    await run({ entity: 'next', capability: 'trigger', action: 'fire' });
    await run({ entity: 'previous', capability: 'trigger', action: 'fire' });
    await run({ entity: 'clear-video-input', capability: 'trigger', action: 'fire' });
    await run({ entity: 'clear-group-group-1', capability: 'trigger', action: 'fire' });
    await run({ entity: 'macro-macro-1', capability: 'trigger', action: 'fire' });
    await run({
      entity: 'look',
      capability: 'source-select',
      action: 'select',
      params: { option: 'LOOK-A' },
    });
    await run({
      entity: 'audience-screens',
      capability: 'power',
      action: 'set',
      params: { state: 'off' },
    });
    await run({ entity: 'stage-screens', capability: 'power', action: 'toggle' });
    await run({ entity: 'media', capability: 'transport', action: 'pause' });
    await run({ entity: 'audio', capability: 'transport', action: 'next' });
    await run({ entity: 'timer-aaaa-1', capability: 'clock', action: 'start' });
    await run({
      entity: 'timer-aaaa-1',
      capability: 'clock',
      action: 'setDuration',
      params: { ms: 600_000 },
    });

    expect(pp.requests).toEqual([
      { method: 'GET', path: '/v1/trigger/next' },
      { method: 'GET', path: '/v1/trigger/previous' },
      { method: 'GET', path: '/v1/clear/layer/video_input' },
      { method: 'GET', path: '/v1/clear/group/GROUP-1/trigger' },
      { method: 'GET', path: '/v1/macro/MACRO-1/trigger' },
      { method: 'GET', path: '/v1/look/LOOK-A/trigger' },
      { method: 'PUT', path: '/v1/status/audience_screens', body: false },
      { method: 'PUT', path: '/v1/status/stage_screens', body: true },
      { method: 'GET', path: '/v1/transport/presentation/pause' },
      { method: 'GET', path: '/v1/trigger/audio/next' },
      { method: 'GET', path: '/v1/timer/AAAA-1/start' },
      {
        method: 'PUT',
        path: '/v1/timer/AAAA-1',
        body: {
          id: { uuid: 'AAAA-1', name: 'Countdown', index: 0 },
          allows_overrun: true,
          countdown: { duration: 600 },
        },
      },
    ]);
  });

  it('refuses what it cannot do, and reports what ProPresenter refuses', async () => {
    await connect();
    const run = (c: Parameters<typeof command>[0]) => driver.handleCommand(command(c));

    await expect(
      run({
        entity: 'look',
        capability: 'source-select',
        action: 'select',
        params: { option: 'NOPE' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(
      run({
        entity: 'audience-screens',
        capability: 'power',
        action: 'set',
        params: { state: 'standby' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(
      run({
        entity: 'timer-bbbb-2',
        capability: 'clock',
        action: 'setDuration',
        params: { ms: 1_000 },
      }),
    ).rejects.toMatchObject({ code: 'unsupported' });
    await expect(
      run({ entity: 'video-countdown', capability: 'clock', action: 'start' }),
    ).rejects.toMatchObject({ code: 'unsupported' });
    await expect(
      run({ entity: 'media', capability: 'transport', action: 'stop' }),
    ).rejects.toMatchObject({
      code: 'unsupported',
    });

    pp.commandStatus = 404;
    await expect(
      run({ entity: 'next', capability: 'trigger', action: 'fire' }),
    ).rejects.toMatchObject({
      code: 'invalid_params',
    });
    pp.commandStatus = 500;
    await expect(
      run({ entity: 'next', capability: 'trigger', action: 'fire' }),
    ).rejects.toMatchObject({
      code: 'device_error',
    });
  });

  it('skips streams this ProPresenter does not offer', async () => {
    pp.unsupportedStreams.add('transport/audio/time');
    await connect();
    expect(pp.streamCount).toBe(1);
    expect(record.logs.some((l) => l.includes("can't stream transport/audio/time"))).toBe(true);
    expect(record.lost).toEqual([]);
  });

  it('asks to reconnect when the stream ends', async () => {
    await connect();
    pp.endStreams();
    await eventually(() => expect(record.lost).toEqual(['ProPresenter closed the status stream']));
  });

  it('asks to reconnect when ProPresenter goes quiet and stops answering', async () => {
    await connect({ idleCheckMs: 50 });
    await pp.close();
    await eventually(() =>
      expect(record.lost[0]).toMatch(/closed the status stream|stopped answering/),
    );
  });

  it('fails to connect when the network API is off or the address is not ProPresenter', async () => {
    pp.data.delete('version');
    await expect(connect()).rejects.toThrow(/network API is off/);
    await driver.destroy();

    pp.data.set('version', { hello: 'world' });
    await expect(connect()).rejects.toThrow(/isn't ProPresenter/);
  });

  it('infers whether the video countdown is running', async () => {
    await connect({ countdownStallMs: 100 });
    pp.push('timer/video_countdown', '00:00:30');
    await eventually(() => expect(clock('video-countdown')).toMatchObject({ ms: 30_000, rate: 0 }));
    pp.push('timer/video_countdown', '00:00:29');
    await eventually(() =>
      expect(clock('video-countdown')).toMatchObject({ ms: 29_000, rate: -1 }),
    );
    // No further updates: the countdown has stopped.
    await eventually(() => expect(clock('video-countdown')).toMatchObject({ ms: 29_000, rate: 0 }));
  });
});
