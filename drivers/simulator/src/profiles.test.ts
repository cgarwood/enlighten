/**
 * The simulator's device profiles. Each must keep the entity keys and capabilities of the real
 * driver it stands in for, so dashboards built against it keep working on real hardware. These
 * tests pin those shapes; they can't prove the real drivers still match, so check the real
 * driver's entity list when changing either.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clockValueAt,
  validateLocalEntityDefinition,
  type Availability,
  type ClockState,
  type DeviceConfig,
  type DriverContext,
  type DriverInstance,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import simulator, { dliveFaderToDb } from './index.ts';

function fakeContext() {
  const state = new Map<string, unknown>();
  const availability = new Map<string, Availability>();
  let entities: LocalEntityDefinition[] = [];
  const telemetry: string[] = [];
  const ctx: DriverContext = {
    deviceId: 'sim',
    log: () => {},
    updateStatus: () => {},
    setEntities: (list) => (entities = list),
    updateState: (key, capability, value) => state.set(`${key}.${capability}`, value),
    setEntityAvailability: (key, value) => availability.set(key, value),
    publishTelemetry: (key) => telemetry.push(key),
    emitEvent: () => {},
    saveConfig: () => {},
    connectionLost: () => {},
  };
  return { ctx, state, availability, entities: () => entities, telemetry };
}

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

const start = (profile: string, config: DeviceConfig = {}) =>
  driver.init({ profile, latencyMs: 100, ...config }, {});

const keys = () => fake.entities().map((e) => e.key);
const entity = (key: string) => fake.entities().find((e) => e.key === key);
const send = (command: LocalCommand) => driver.handleCommand(command);
/** Let the simulated device confirm. */
const confirm = () => vi.advanceTimersByTimeAsync(100);

function expectValidEntities() {
  for (const e of fake.entities()) {
    expect(validateLocalEntityDefinition(e), e.key).toMatchObject({ ok: true });
  }
}

describe('profile selection', () => {
  it('defaults to basic', async () => {
    await driver.init({}, {});
    expect(keys()).toContain('switcher');
  });

  it('refuses an unknown profile', async () => {
    await expect(start('nope')).rejects.toThrow('Unknown simulator profile');
  });

  it('stays unreachable in any profile when told to', async () => {
    await expect(start('dlive', { offline: true })).rejects.toThrow('switched off');
  });
});

describe('dlive profile', () => {
  it('mirrors the dLive driver', async () => {
    await start('dlive');
    expectValidEntities();
    expect(keys()).toEqual([
      ...Array.from({ length: 8 }, (_, i) => `ip-${i + 1}`),
      'main-1',
      'dca-1',
      'dca-2',
      'dca-3',
      'dca-4',
      'mute-group-1',
      'mute-group-2',
      'scene',
    ]);
    expect(entity('ip-1')).toMatchObject({
      name: 'VIP 1',
      capabilities: { level: { hasDb: true }, mute: {}, meter: { channels: ['L', 'R'] } },
    });
    expect(entity('ip-8')?.name).toBe('Keys');
    expect(entity('dca-1')?.capabilities).toEqual({ level: { hasDb: true }, mute: {} });
    expect(entity('mute-group-1')).toEqual({
      key: 'mute-group-1',
      name: 'Mute group 1',
      capabilities: { mute: {} },
    });
    expect(fake.state.get('ip-1.level')).toEqual({ value: 107 / 127, db: 0 });
    expect(fake.state.get('scene.source-select')).toEqual({
      selected: null,
      options: [
        { id: 'scene-1', label: 'Service default' },
        { id: 'scene-2', label: 'Walk-in' },
        { id: 'scene-3', label: 'Speaking only' },
        { id: 'scene-4', label: 'Video playback' },
      ],
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(fake.telemetry).toContain('ip-1');
    expect(fake.telemetry).toContain('main-1');
  });

  it('snaps levels to the desk fader grid and reports dB', async () => {
    await start('dlive', { inputs: 2 });
    await send({ entity: 'ip-2', capability: 'level', action: 'set', params: { value: 0.5 } });
    await confirm();
    expect(fake.state.get('ip-2.level')).toEqual({ value: 64 / 127, db: (64 - 107) / 2 });
    await send({ entity: 'ip-2', capability: 'level', action: 'set', params: { value: 0 } });
    await confirm();
    expect(fake.state.get('ip-2.level')).toEqual({ value: 0 });
    expect(dliveFaderToDb(10)).toBeCloseTo((10 * 64) / 127 - 54);
  });

  it('recalls a scene', async () => {
    await start('dlive');
    await send({
      entity: 'scene',
      capability: 'source-select',
      action: 'select',
      params: { option: 'scene-2' },
    });
    await confirm();
    expect(fake.state.get('scene.source-select')).toMatchObject({ selected: 'scene-2' });
    expect(fake.state.get('ip-1.mute')).toEqual({ muted: true });
    expect(fake.state.get('ip-6.mute')).toEqual({ muted: false });
  });
});

describe('onyx profile', () => {
  it('mirrors the ONYX driver connected through Manager', async () => {
    await start('onyx');
    expectValidEntities();
    expect(keys()).toEqual([
      ...Array.from({ length: 8 }, (_, i) => `cuelist-${i + 1}`),
      'release-all',
      'release-all-dimmer-first',
      'release-all-and-overrides',
      'release-overrides',
      'clear-programmer',
      'onyx',
    ]);
    expect(entity('cuelist-1')).toEqual({
      key: 'cuelist-1',
      name: 'House Lights',
      capabilities: { switch: {}, level: {}, transport: { actions: ['next', 'previous'] } },
    });
    expect(fake.state.get('onyx.status')).toEqual({ value: 'Running', severity: 'ok' });
    expect(fake.state.has('cuelist-3.level')).toBe(false);
  });

  it('goes, sets a level and releases all', async () => {
    await start('onyx');
    await send({ entity: 'cuelist-3', capability: 'switch', action: 'set', params: { on: true } });
    await send({ entity: 'cuelist-3', capability: 'level', action: 'set', params: { value: 1 } });
    await confirm();
    expect(fake.state.get('cuelist-3.switch')).toEqual({ on: true });
    expect(fake.state.get('cuelist-3.transport')).toEqual({ state: 'playing' });
    expect(fake.state.get('cuelist-3.level')).toEqual({ value: 1 });
    await send({ entity: 'release-all', capability: 'trigger', action: 'fire', params: {} });
    await confirm();
    expect(fake.state.get('cuelist-3.switch')).toEqual({ on: false });
    expect(fake.state.get('cuelist-1.switch')).toEqual({ on: false });
  });

  it('takes everything offline when ONYX is not running', async () => {
    await start('onyx', { runningOnyx: false });
    expect(fake.state.get('onyx.status')).toEqual({ value: 'Not running', severity: 'error' });
    expect(fake.availability.get('cuelist-1')).toEqual({
      online: false,
      reason: 'ONYX is not running',
    });
    expect(fake.availability.get('release-all')?.online).toBe(false);
    await expect(
      send({ entity: 'cuelist-1', capability: 'switch', action: 'toggle', params: {} }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('propresenter profile', () => {
  const COUNTDOWN = 'timer-a3c9e2f0-1d4b-4e6a-8c7f-2b9d0e1f3a41';

  it('mirrors the ProPresenter driver', async () => {
    await start('propresenter');
    expectValidEntities();
    const list = keys();
    expect(list.slice(0, 10)).toEqual([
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
    ]);
    expect(list.filter((k) => k.startsWith('timer-'))).toHaveLength(2);
    expect(list).toContain(COUNTDOWN);
    expect(list.filter((k) => k.startsWith('clear-') && !k.startsWith('clear-group-'))).toEqual([
      'clear-slide',
      'clear-media',
      'clear-audio',
      'clear-props',
      'clear-messages',
      'clear-announcements',
      'clear-video-input',
    ]);
    expect(list.filter((k) => k.startsWith('clear-group-'))).toHaveLength(2);
    expect(list.filter((k) => k.startsWith('macro-'))).toHaveLength(3);
    expect(entity('media')?.capabilities).toEqual({
      transport: { actions: ['play', 'pause', 'next', 'previous'] },
      'now-playing': {},
      clock: { toleranceMs: 500 },
    });
    expect(entity(COUNTDOWN)).toMatchObject({
      name: 'Service countdown',
      capabilities: { clock: { controllable: true, toleranceMs: 1000 } },
    });
    expect(fake.state.get('presentation.status')).toEqual({
      value: 'Sunday Service · slide 3 of 12',
      severity: 'ok',
    });
  });

  it('steps through slides and clears the slide layer', async () => {
    await start('propresenter');
    await send({ entity: 'next', capability: 'trigger', action: 'fire', params: {} });
    await confirm();
    expect(fake.state.get('presentation.status')).toMatchObject({
      value: 'Sunday Service · slide 4 of 12',
    });
    const text = (fake.state.get('slide.status') as { value: string }).value;
    expect(text).not.toBe('');
    await send({ entity: 'clear-slide', capability: 'trigger', action: 'fire', params: {} });
    await confirm();
    expect(fake.state.get('slide.status')).toEqual({ value: '', severity: 'ok' });
  });

  it('runs a timer', async () => {
    await start('propresenter');
    await send({ entity: COUNTDOWN, capability: 'clock', action: 'start', params: {} });
    await confirm();
    const clock = fake.state.get(`${COUNTDOWN}.clock`) as ClockState;
    expect(clock).toMatchObject({ kind: 'countdown', rate: -1, durationMs: 300_000 });
    expect(clockValueAt(clock, clock.at + 1000)).toBe(clock.ms - 1000);
  });

  it('has the remote-control entities of the ProPresenter driver', async () => {
    await start('propresenter');
    const list = keys();
    for (const key of [
      'slides',
      'playlist',
      'announcement',
      'stage-message',
      'capture',
      'library',
      'playlists',
      'media-library',
      'audio-library',
    ]) {
      expect(list).toContain(key);
    }
    expect(list.filter((k) => k.startsWith('message-'))).toHaveLength(1);
    expect(list.filter((k) => k.startsWith('prop-'))).toHaveLength(2);
    expect(list.filter((k) => k.startsWith('stage-screen-'))).toHaveLength(1);
    expect(fake.state.get('slides.sequence')).toMatchObject({
      index: 2,
      count: 12,
      title: 'Sunday Service',
    });
  });

  it('goes to a slide from the slide grid or the playlists, keeping both in step', async () => {
    await start('propresenter');
    await send({ entity: 'slides', capability: 'sequence', action: 'go', params: { index: 7 } });
    await confirm();
    expect(fake.state.get('presentation.status')).toMatchObject({
      value: 'Sunday Service · slide 8 of 12',
    });
    expect(fake.state.get('slides.sequence')).toMatchObject({ index: 7 });

    await send({ entity: 'next', capability: 'trigger', action: 'fire', params: {} });
    await confirm();
    expect(fake.state.get('slides.sequence')).toMatchObject({ index: 8 });

    const items = await driver.handleBrowse!({ entity: 'playlists', path: 'item:4' });
    expect(items.items).toHaveLength(12);
    await send({
      entity: 'playlists',
      capability: 'browse',
      action: 'fire',
      params: { path: items.items[3]!.path },
    });
    await confirm();
    expect(fake.state.get('slides.sequence')).toMatchObject({ index: 3 });
  });

  it('draws slide thumbnails', async () => {
    await start('propresenter');
    const asset = await driver.fetchAsset!('slide/1');
    expect(asset.contentType).toBe('image/svg+xml');
    expect(new TextDecoder().decode(asset.data)).toContain('Morning breaks across the hills');
    await expect(driver.fetchAsset!('slide/99')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('shows a message with its field filled in', async () => {
    await start('propresenter');
    const key = keys().find((k) => k.startsWith('message-'))!;
    await send({
      entity: key,
      capability: 'message',
      action: 'show',
      params: { fields: { Child: 'A12' } },
    });
    await confirm();
    expect(fake.state.get(`${key}.message`)).toMatchObject({
      visible: true,
      fields: [{ name: 'Child', value: 'A12' }],
    });
  });

  it('plays audio and moves the playhead', async () => {
    await start('propresenter');
    await send({ entity: 'audio', capability: 'transport', action: 'play', params: {} });
    await confirm();
    expect(fake.state.get('audio.transport')).toEqual({ state: 'playing' });
    expect(fake.state.get('audio.now-playing')).toMatchObject({ title: 'Walk-in Mix' });
    expect(fake.state.get('audio.clock')).toMatchObject({ kind: 'playhead', rate: 1 });
  });
});

describe('atem profile', () => {
  it('mirrors the ATEM driver with one M/E', async () => {
    await start('atem');
    expectValidEntities();
    expect(fake.entities().slice(0, 4)).toEqual([
      { key: 'me1-program', name: 'Program', capabilities: { 'source-select': {} } },
      { key: 'me1-preview', name: 'Preview', capabilities: { 'source-select': {} } },
      { key: 'me1-cut', name: 'Cut', capabilities: { trigger: {} } },
      { key: 'me1-auto', name: 'Auto', capabilities: { trigger: {} } },
    ]);
    const options = (fake.state.get('me1-program.source-select') as { options: { id: string }[] })
      .options;
    expect(options.map((o) => o.id)).toEqual(
      expect.arrayContaining(['in-1', 'in-6', 'in-1000', 'in-3010']),
    );
  });

  it('has keyers, macros and an audio mixer', async () => {
    await start('atem');
    expect(keys().slice(4)).toEqual([
      'me1-key-1',
      'me1-key-2',
      'dsk-1',
      'dsk-1-auto',
      'macro-1',
      'macro-2',
      'macro-status',
      'macro-stop',
      'macro-continue',
      'audio-1',
      'audio-4',
      'audio-1001',
      'audio-2001',
      'audio-master',
    ]);
    await send({ entity: 'me1-key-1', capability: 'switch', action: 'toggle', params: {} });
    await send({ entity: 'dsk-1-auto', capability: 'trigger', action: 'fire', params: {} });
    await send({ entity: 'macro-1', capability: 'trigger', action: 'fire', params: {} });
    await send({ entity: 'audio-1', capability: 'mute', action: 'toggle', params: {} });
    await send({ entity: 'audio-4', capability: 'level', action: 'set', params: { value: 0 } });
    await confirm();
    expect(fake.state.get('me1-key-1.switch')).toEqual({ on: true });
    expect(fake.state.get('macro-status.status')).toMatchObject({ value: 'Running Walk in' });
    expect(fake.state.get('audio-1.mute')).toEqual({ muted: false });
    expect(fake.state.get('audio-4.level')).toEqual({ value: 0 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fake.state.get('dsk-1.switch')).toEqual({ on: true });
    expect(fake.state.get('macro-status.status')).toMatchObject({ value: 'Idle' });
    await expect(
      send({ entity: 'audio-master', capability: 'mute', action: 'toggle', params: {} }),
    ).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('cuts at once and auto-transitions after a second', async () => {
    await start('atem');
    await send({ entity: 'me1-cut', capability: 'trigger', action: 'fire', params: {} });
    await confirm();
    expect(fake.state.get('me1-program.source-select')).toMatchObject({ selected: 'in-2' });
    expect(fake.state.get('me1-preview.source-select')).toMatchObject({ selected: 'in-1' });
    await send({ entity: 'me1-auto', capability: 'trigger', action: 'fire', params: {} });
    await confirm();
    expect(fake.state.get('me1-program.source-select')).toMatchObject({ selected: 'in-2' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.state.get('me1-program.source-select')).toMatchObject({ selected: 'in-1' });
  });
});

describe('videohub profile', () => {
  it('mirrors the Videohub driver', async () => {
    await start('videohub');
    expectValidEntities();
    expect(keys()).toEqual(Array.from({ length: 8 }, (_, i) => `out-${i + 1}`));
    expect(entity('out-1')).toEqual({
      key: 'out-1',
      name: 'Side screens',
      capabilities: { 'source-select': {} },
    });
    const route = fake.state.get('out-1.source-select') as {
      selected: string;
      options: { id: string; label: string }[];
    };
    expect(route.options).toHaveLength(12);
    expect(route.options[0]).toEqual({ id: 'in-1', label: 'Camera 1' });
    expect(route.selected).toBe('in-4');
  });

  it('routes, and refuses a locked output', async () => {
    await start('videohub', { lockedOutput: 3 });
    expect(fake.availability.get('out-3')).toEqual({
      online: false,
      reason: 'Locked on the router by another user',
    });
    expect(fake.availability.get('out-1')).toEqual({ online: true });
    await send({
      entity: 'out-1',
      capability: 'source-select',
      action: 'select',
      params: { option: 'in-2' },
    });
    await confirm();
    expect(fake.state.get('out-1.source-select')).toMatchObject({ selected: 'in-2' });
    await expect(
      send({
        entity: 'out-3',
        capability: 'source-select',
        action: 'select',
        params: { option: 'in-2' },
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('wireless profile', () => {
  it('mirrors the Shure driver', async () => {
    await start('wireless');
    expectValidEntities();
    expect(keys()).toEqual(
      [1, 2, 3].flatMap((n) => [
        `rx-${n}`,
        `rx-${n}-battery`,
        `rx-${n}-runtime`,
        `rx-${n}-pack`,
        `rx-${n}-rf`,
        `rx-${n}-rf-level`,
        `rx-${n}-frequency`,
      ]),
    );
    expect(Object.keys(entity('rx-1')!.capabilities)).toEqual(['mute', 'meter']);
    expect(entity('rx-1-battery')).toEqual({
      key: 'rx-1-battery',
      name: 'VIP 1 battery',
      capabilities: { sensor: { unit: '%', deviceClass: 'battery' } },
    });
    expect(entity('rx-3-rf')?.capabilities).toEqual({ sensor: { unit: 'bars' } });
    expect(fake.state.get('rx-2-battery.sensor')).toEqual({ value: 14 });
    expect(fake.state.get('rx-1-pack.sensor')).toEqual({ value: 'live' });
  });

  it('mutes a channel on the receiver', async () => {
    await start('wireless');
    await send({ entity: 'rx-1', capability: 'mute', action: 'toggle', params: {} });
    await confirm();
    expect(fake.state.get('rx-1.mute')).toEqual({ muted: true });
  });

  it('drains batteries, jitters RF and flips packs', async () => {
    await start('wireless');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const battery = (fake.state.get('rx-1-battery.sensor') as { value: number }).value;
    expect(battery).toBeLessThan(82);
    const rf = (fake.state.get('rx-1-rf.sensor') as { value: number }).value;
    expect(rf).toBeGreaterThanOrEqual(0);
    expect(rf).toBeLessThanOrEqual(4);
    await expect(
      send({ entity: 'rx-1-pack', capability: 'trigger', action: 'fire', params: {} }),
    ).rejects.toMatchObject({ code: 'unsupported' });
  });
});

describe('music profile', () => {
  it('declares Music and Spotify players', async () => {
    await start('music');
    expectValidEntities();
    // The same keys and capabilities as the Spotify driver: change both together.
    expect(keys()).toEqual(['music', 'spotify', 'spotify-output']);
    expect(entity('music')).toEqual({
      key: 'music',
      name: 'Music',
      capabilities: {
        transport: {
          actions: ['play', 'pause', 'next', 'previous', 'seek', 'shuffle', 'repeat'],
        },
        'now-playing': {},
        clock: { toleranceMs: 500 },
        'source-select': {},
        level: {},
        browse: {},
      },
    });
    expect(entity('spotify-output')?.capabilities).toEqual({ 'source-select': {} });
    expect(fake.availability.get('spotify')).toEqual({ online: true });
  });

  it('plays and moves on to the next track at the end', async () => {
    await start('music');
    await send({ entity: 'music', capability: 'transport', action: 'play', params: {} });
    await confirm();
    expect(fake.state.get('music.transport')).toEqual({
      state: 'playing',
      shuffle: false,
      repeat: 'all',
    });
    expect(fake.state.get('music.now-playing')).toMatchObject({ title: 'Morning Light' });
    const clock = fake.state.get('music.clock') as ClockState;
    expect(clock).toMatchObject({ kind: 'playhead', rate: 1, durationMs: 214_000 });
    await vi.advanceTimersByTimeAsync(214_000);
    expect(fake.state.get('music.now-playing')).toMatchObject({ title: 'Still Waters' });
  });

  it('switches playlists', async () => {
    await start('music');
    await send({
      entity: 'music',
      capability: 'source-select',
      action: 'select',
      params: { option: 'christmas' },
    });
    await confirm();
    expect(fake.state.get('music.source-select')).toMatchObject({ selected: 'christmas' });
    expect(fake.state.get('music.now-playing')).toMatchObject({ title: 'Winter Hymn' });
  });

  it('seeks, shuffles and repeats', async () => {
    await start('music');
    await send({
      entity: 'music',
      capability: 'transport',
      action: 'seek',
      params: { ms: 60_000 },
    });
    await send({
      entity: 'music',
      capability: 'transport',
      action: 'repeat',
      params: { mode: 'one' },
    });
    await send({ entity: 'music', capability: 'transport', action: 'play', params: {} });
    await confirm();
    expect((fake.state.get('music.clock') as ClockState).ms).toBeGreaterThanOrEqual(60_000);
    await vi.advanceTimersByTimeAsync(154_100);
    // Repeating the one track: still Morning Light, from the top.
    expect(fake.state.get('music.now-playing')).toMatchObject({ title: 'Morning Light' });
    expect(fake.state.get('music.transport')).toMatchObject({ repeat: 'one' });
  });

  it('browses playlists and search, and plays from them', async () => {
    await start('music');
    const top = await driver.handleBrowse!({ entity: 'spotify', path: null });
    expect(top.items[1]).toMatchObject({ path: 'playlist:top-worship', folder: true, fire: true });
    const list = await driver.handleBrowse!({ entity: 'spotify', path: 'playlist:instrumental' });
    expect(list).toMatchObject({ kind: 'Playlist', fire: true });
    expect(list.items[2]).toMatchObject({ label: 'Ambient Pads', durationMs: 360_000 });
    const found = await driver.handleBrowse!({ entity: 'spotify', path: null, query: 'maren' });
    expect(found.items.map((i) => i.label)).toEqual(['Ocean Deep', 'Faithful One']);
    await send({
      entity: 'spotify',
      capability: 'browse',
      action: 'fire',
      params: { path: 'track:instrumental:1' },
    });
    await confirm();
    expect(fake.state.get('spotify.now-playing')).toMatchObject({ title: 'Piano Prayers II' });
    expect(fake.state.get('spotify.transport')).toMatchObject({ state: 'playing' });
  });

  it('takes Spotify offline without internet', async () => {
    await start('music', { internet: false });
    expect(fake.availability.get('spotify')).toEqual({
      online: false,
      reason: 'No internet connection',
    });
    await expect(
      send({ entity: 'spotify', capability: 'transport', action: 'play', params: {} }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('power profile', () => {
  it('uses Home Assistant entity ids and capabilities', async () => {
    await start('power');
    expectValidEntities();
    expect(keys()).toEqual([
      'switch.nx_wing',
      'switch.stage_rack',
      'switch.amp_rack',
      'switch.lobby_tv',
      'input_boolean.panel_lock',
      'light.house',
      'light.balcony',
      'sensor.rack_temperature',
      'media_player.side_projector',
    ]);
    expect(entity('light.house')?.capabilities).toEqual({
      power: {},
      level: {},
      color: { modes: ['temperature'], minKelvin: 2000, maxKelvin: 6500 },
    });
    expect(entity('sensor.rack_temperature')?.capabilities).toEqual({
      sensor: { unit: '°C', deviceClass: 'temperature' },
    });
    expect(fake.state.get('light.house.color')).toEqual({ mode: 'temperature', kelvin: 3000 });
  });

  it('switches, and dims a light on', async () => {
    await start('power');
    await send({ entity: 'switch.lobby_tv', capability: 'switch', action: 'toggle', params: {} });
    await send({
      entity: 'light.balcony',
      capability: 'level',
      action: 'set',
      params: { value: 0.5 },
    });
    await confirm();
    expect(fake.state.get('switch.lobby_tv.switch')).toEqual({ on: true });
    expect(fake.state.get('light.balcony.power')).toEqual({ state: 'on' });
    expect(fake.state.get('light.balcony.level')).toEqual({ value: 128 / 255 });
  });

  it('refuses a colour temperature out of range', async () => {
    await start('power');
    await expect(
      send({
        entity: 'light.house',
        capability: 'color',
        action: 'setTemperature',
        params: { kelvin: 9000 },
      }),
    ).rejects.toMatchObject({ code: 'invalid_params' });
  });
});

describe('roku profile', () => {
  it('uses the shared TV layout, as drivers/roku does', async () => {
    await start('roku');
    expectValidEntities();
    expect(fake.entities().map((e) => [e.key, Object.keys(e.capabilities)])).toEqual([
      ['tv', ['power', 'source-select', 'remote']],
      ['apps', ['source-select']],
    ]);
    expect(fake.state.get('tv.power')).toEqual({ state: 'off' });
    expect(fake.state.get('tv.source-select')).toMatchObject({ selected: null });
  });

  it('wakes on an input key, and deselects the input while an app is on screen', async () => {
    await start('roku');
    await send({
      entity: 'tv',
      capability: 'source-select',
      action: 'select',
      params: { option: 'hdmi2' },
    });
    await confirm();
    expect(fake.state.get('tv.power')).toEqual({ state: 'on' });
    expect(fake.state.get('tv.source-select')).toMatchObject({ selected: 'hdmi2' });

    await send({
      entity: 'apps',
      capability: 'source-select',
      action: 'select',
      params: { option: '837' },
    });
    await confirm();
    expect(fake.state.get('apps.source-select')).toMatchObject({ selected: '837' });
    expect(fake.state.get('tv.source-select')).toMatchObject({ selected: null });

    await expect(
      send({ entity: 'tv', capability: 'remote', action: 'press', params: { key: 'guide' } }),
    ).rejects.toMatchObject({ code: 'invalid_params' });
  });
});
