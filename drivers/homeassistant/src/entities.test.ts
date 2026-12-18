/**
 * Attribute shapes here are copied from a real Home Assistant 2026.12 install (names changed).
 * They prove the mapping reads those shapes; they can't prove every integration fills the
 * attributes the same way.
 */
import { describe, expect, it } from 'vitest';
import {
  validateCapabilityMeta,
  validateCapabilityState,
  validateActionParams,
  type CapabilityType,
  type LocalCommand,
} from '@enlighten/core';
import { describeEntity, serviceCallFor, type HassState } from './entities.ts';

const BASE = 'http://ha.local:8123';

const hass = (entity_id: string, state: string, attributes: Record<string, unknown> = {}) =>
  ({ entity_id, state, attributes, last_updated: '2026-12-18T13:00:00.000000+00:00' }) as HassState;

/** Describe, and check every definition and state against the capability catalog. */
function describe_(state: HassState) {
  const result = describeEntity(state, BASE);
  if (!result) throw new Error(`${state.entity_id} not supported`);
  for (const [type, meta] of Object.entries(result.definition.capabilities)) {
    const check = validateCapabilityMeta(type as CapabilityType, meta);
    if (!check.ok) throw new Error(`${type} meta: ${check.error}`);
  }
  for (const update of result.states) {
    const check = validateCapabilityState(update.capability, update.state);
    if (!check.ok) throw new Error(`${update.capability} state: ${check.error}`);
  }
  return {
    ...result,
    caps: Object.keys(result.definition.capabilities).sort(),
    state: Object.fromEntries(result.states.map((s) => [s.capability, s.state])),
  };
}

/** Build a command, checking its params against the catalog as the server would. */
function command(entity: string, capability: CapabilityType, action: string, params = {}) {
  const check = validateActionParams(capability, action, params);
  if (!check.ok) throw new Error(check.error);
  return { entity, capability, action, params } as LocalCommand;
}

const DIMMER = hass('light.stage_wash', 'on', {
  supported_color_modes: ['brightness'],
  color_mode: 'brightness',
  brightness: 128,
  friendly_name: 'Stage wash',
  supported_features: 40,
});

const COLOR_LIGHT = hass('light.uplights', 'on', {
  supported_color_modes: ['color_temp', 'hs'],
  color_mode: 'hs',
  brightness: 255,
  hs_color: [240, 50],
  min_color_temp_kelvin: 2000,
  max_color_temp_kelvin: 6500,
  friendly_name: 'Uplights',
});

const THERMOSTAT = hass('climate.auditorium', 'heat', {
  hvac_modes: ['off', 'heat', 'cool', 'heat_cool'],
  temperature_unit: '°F',
  min_temp: 45,
  max_temp: 92,
  fan_modes: ['on', 'auto'],
  current_temperature: 69,
  temperature: 69,
  target_temp_high: null,
  target_temp_low: null,
  current_humidity: 45,
  hvac_action: 'idle',
  friendly_name: 'Auditorium',
  supported_features: 399,
});

const FAN = hass('fan.baptistry', 'off', {
  preset_modes: ['on', 'auto', 'smart'],
  percentage: 0,
  percentage_step: 33.333333333333336,
  preset_mode: null,
  friendly_name: 'Baptistry fan',
  supported_features: 49,
});

const SPEAKER = hass('media_player.lobby', 'playing', {
  volume_level: 0.4,
  is_volume_muted: false,
  media_title: 'Song',
  media_artist: 'Band',
  media_position: 30,
  media_position_updated_at: '2026-12-18T13:00:00+00:00',
  media_duration: 200,
  entity_picture: '/api/media_player_proxy/media_player.lobby?token=abc',
  source_list: ['Line in', 'Spotify'],
  source: 'Spotify',
  friendly_name: 'Lobby speaker',
  // pause, volume set, volume mute, previous, next, turn on/off, select source, stop, play
  supported_features: 1 | 4 | 8 | 16 | 32 | 128 | 256 | 2048 | 4096 | 16384,
});

describe('describeEntity', () => {
  it('ignores domains it does not support', () => {
    expect(describeEntity(hass('camera.lobby', 'idle'), BASE)).toBeNull();
  });

  it('uses the entity id as the key and the friendly name as the name', () => {
    const { definition } = describe_(DIMMER);
    expect(definition.key).toBe('light.stage_wash');
    expect(definition.name).toBe('Stage wash');
    expect(describe_(hass('input_boolean.x', 'on')).definition.name).toBe('input_boolean.x');
  });

  it('marks unavailable entities offline and reports no state for them', () => {
    const result = describe_(hass('switch.nx_wing', 'unavailable'));
    expect(result.availability).toEqual({ online: false, reason: 'Unavailable in Home Assistant' });
    expect(result.states).toEqual([]);
  });

  it('maps binary sensors and sensors to sensor readings', () => {
    const door = describe_(hass('binary_sensor.door', 'on', { device_class: 'door' }));
    expect(door.definition.capabilities).toEqual({ sensor: { deviceClass: 'door' } });
    expect(door.state.sensor).toEqual({ value: true });
    expect(describe_(hass('binary_sensor.door', 'unknown')).state.sensor).toEqual({ value: null });

    const temp = describe_(
      hass('sensor.temp', '68.5', { unit_of_measurement: '°F', device_class: 'temperature' }),
    );
    expect(temp.definition.capabilities.sensor).toEqual({ unit: '°F', deviceClass: 'temperature' });
    expect(temp.state.sensor).toEqual({ value: 68.5 });
    expect(describe_(hass('sensor.mode', 'Eco')).state.sensor).toEqual({ value: 'Eco' });
    expect(describe_(hass('sensor.mode', 'unknown')).state.sensor).toEqual({ value: null });
  });

  it('maps switches and input booleans to switch', () => {
    expect(describe_(hass('switch.nx_wing', 'on')).state.switch).toEqual({ on: true });
    expect(describe_(hass('input_boolean.service', 'off')).state.switch).toEqual({ on: false });
    expect(describe_(hass('switch.nx_wing', 'unknown')).states).toEqual([]);
  });

  it('maps a dimmer to power and level', () => {
    const on = describe_(DIMMER);
    expect(on.caps).toEqual(['level', 'power']);
    expect(on.state.power).toEqual({ state: 'on' });
    expect(on.state.level).toEqual({ value: 128 / 255 });

    const off = describe_({
      ...DIMMER,
      state: 'off',
      attributes: { ...DIMMER.attributes, brightness: null },
    });
    expect(off.state.level).toEqual({ value: 0 });
  });

  it('reports power as unknown for a light or fan whose state Home Assistant doesn’t know', () => {
    const light = describe_({ ...DIMMER, state: 'unknown' });
    expect(light.states).toEqual([{ capability: 'power', state: { state: 'unknown' } }]);
    const fan = describe_({ ...FAN, state: 'unknown' });
    expect(fan.states).toEqual([{ capability: 'power', state: { state: 'unknown' } }]);
  });

  it('maps an on/off light to power only', () => {
    const result = describe_(hass('light.exit', 'off', { supported_color_modes: ['onoff'] }));
    expect(result.caps).toEqual(['power']);
  });

  it('maps a colour light to power, level and colour', () => {
    const result = describe_(COLOR_LIGHT);
    expect(result.caps).toEqual(['color', 'level', 'power']);
    expect(result.definition.capabilities.color).toEqual({
      modes: ['temperature', 'hs'],
      minKelvin: 2000,
      maxKelvin: 6500,
    });
    expect(result.state.color).toEqual({ mode: 'hs', hue: 240, saturation: 0.5 });

    const white = describe_({
      ...COLOR_LIGHT,
      attributes: { ...COLOR_LIGHT.attributes, color_mode: 'color_temp', color_temp_kelvin: 3000 },
    });
    expect(white.state.color).toEqual({ mode: 'temperature', kelvin: 3000 });
  });

  it('maps a thermostat to climate', () => {
    const result = describe_(THERMOSTAT);
    expect(result.definition.capabilities.climate).toEqual({
      unit: '°F',
      min: 45,
      max: 92,
      modes: ['off', 'heat', 'cool', 'heat_cool'],
      target: true,
      targetRange: true,
    });
    expect(result.state.climate).toEqual({
      mode: 'heat',
      action: 'idle',
      current: 69,
      target: 69,
      humidity: 45,
    });
  });

  it('maps a fan to power and speed, and presets only when the feature bit says so', () => {
    const result = describe_(FAN);
    expect(result.caps).toEqual(['level', 'power']);
    expect(result.state.level).toEqual({ value: 0 });

    const withPresets = describe_({
      ...FAN,
      attributes: { ...FAN.attributes, supported_features: 49 | 8 },
    });
    expect(withPresets.caps).toEqual(['level', 'power', 'source-select']);
    expect(withPresets.state['source-select']).toEqual({
      selected: null,
      options: [
        { id: 'on', label: 'on' },
        { id: 'auto', label: 'auto' },
        { id: 'smart', label: 'smart' },
      ],
    });
  });

  it('maps a media player by its feature bits', () => {
    const result = describe_(SPEAKER);
    expect(result.caps).toEqual([
      'clock',
      'level',
      'mute',
      'now-playing',
      'power',
      'source-select',
      'transport',
    ]);
    expect(result.definition.capabilities.transport).toEqual({
      actions: ['play', 'pause', 'stop', 'next', 'previous'],
    });
    expect(result.state.transport).toEqual({ state: 'playing' });
    expect(result.state.power).toEqual({ state: 'on' });
    expect(result.state.level).toEqual({ value: 0.4 });
    expect(result.state['now-playing']).toEqual({
      title: 'Song',
      artist: 'Band',
      artworkUrl: 'http://ha.local:8123/api/media_player_proxy/media_player.lobby?token=abc',
    });
    expect(result.state.clock).toEqual({
      kind: 'playhead',
      ms: 30_000,
      at: Date.parse('2026-12-18T13:00:00+00:00'),
      rate: 1,
      durationMs: 200_000,
    });
    expect(result.state['source-select']).toMatchObject({ selected: 'Spotify' });
  });

  it('maps an Echo-style speaker (volume and mute only)', () => {
    const echo = describe_(
      hass('media_player.echo', 'idle', {
        volume_level: 0.4,
        is_volume_muted: false,
        supported_features: 5644,
      }),
    );
    // 5644 = volume set, mute, play media, volume step, stop
    expect(echo.caps).toEqual(['clock', 'level', 'mute', 'now-playing', 'transport']);
    expect(echo.definition.capabilities.transport).toEqual({ actions: ['stop'] });
    expect(echo.state.transport).toEqual({ state: 'stopped' });
  });

  it('gives a media player with no usable features a status, so it still shows', () => {
    const result = describe_(hass('media_player.kiosk', 'idle', { supported_features: 131072 }));
    expect(result.caps).toEqual(['status']);
    expect(result.state.status).toEqual({ value: 'idle', severity: 'ok' });
  });

  it('maps input_number and number to number', () => {
    const result = describe_(
      hass('input_number.target', '70.0', {
        min: 60,
        max: 80,
        step: 1,
        mode: 'box',
        unit_of_measurement: '°F',
      }),
    );
    expect(result.definition.capabilities.number).toEqual({
      min: 60,
      max: 80,
      step: 1,
      unit: '°F',
    });
    expect(result.state.number).toEqual({ value: 70 });
    expect(describe_(hass('number.delay', 'unknown', { min: 0, max: 10 })).states).toEqual([]);
  });

  it('maps input_text to text', () => {
    const result = describe_(
      hass('input_text.welcome', 'Hello', { min: 0, max: 100, mode: 'text' }),
    );
    expect(result.definition.capabilities.text).toEqual({ minLength: 0, maxLength: 100 });
    expect(result.state.text).toEqual({ value: 'Hello' });
    expect(describe_(hass('input_text.welcome', 'unknown')).state.text).toEqual({ value: '' });
    expect(
      describe_(hass('input_text.pin', '', { mode: 'password' })).definition.capabilities.text,
    ).toEqual({
      password: true,
    });
  });

  it('maps input_select to a source select', () => {
    const result = describe_(
      hass('input_select.mode', 'Day', { options: ['Morning', 'Day', 'Evening'] }),
    );
    expect(result.state['source-select']).toMatchObject({ selected: 'Day' });
  });

  it('maps date and time entities to datetime, in ISO 8601', () => {
    const both = describe_(
      hass('input_datetime.away', '2026-12-18 08:15:21', { has_date: true, has_time: true }),
    );
    expect(both.definition.capabilities.datetime).toEqual({ hasDate: true, hasTime: true });
    expect(both.state.datetime).toEqual({ value: '2026-12-18T08:15:21' });

    const time = describe_(
      hass('input_datetime.start', '09:00:00', { has_date: false, has_time: true }),
    );
    expect(time.state.datetime).toEqual({ value: '09:00:00' });

    expect(
      describe_(hass('date.next_service', '2026-12-20')).definition.capabilities.datetime,
    ).toEqual({
      hasDate: true,
      hasTime: false,
    });
    expect(describe_(hass('datetime.alarm', '2026-12-20T14:30:00+00:00')).state.datetime).toEqual({
      value: '2026-12-20T14:30:00+00:00',
    });
    expect(describe_(hass('time.wake', 'unknown')).state.datetime).toEqual({ value: null });
  });
});

describe('serviceCallFor', () => {
  it('turns power and switch commands into turn_on, turn_off and toggle', () => {
    expect(
      serviceCallFor(DIMMER, command('light.stage_wash', 'power', 'set', { state: 'off' })),
    ).toEqual({
      domain: 'light',
      service: 'turn_off',
    });
    expect(
      serviceCallFor(
        hass('switch.nx_wing', 'off'),
        command('switch.nx_wing', 'switch', 'set', { on: true }),
      ),
    ).toEqual({
      domain: 'switch',
      service: 'turn_on',
    });
    expect(
      serviceCallFor(
        hass('input_boolean.x', 'off'),
        command('input_boolean.x', 'switch', 'toggle'),
      ),
    ).toEqual({
      domain: 'input_boolean',
      service: 'toggle',
    });
    expect(() =>
      serviceCallFor(SPEAKER, command('media_player.lobby', 'power', 'set', { state: 'standby' })),
    ).toThrow(/standby/);
  });

  it('sets light brightness, and turns the light off at zero', () => {
    expect(
      serviceCallFor(DIMMER, command('light.stage_wash', 'level', 'set', { value: 0.5 })),
    ).toEqual({
      domain: 'light',
      service: 'turn_on',
      data: { brightness: 128 },
    });
    expect(
      serviceCallFor(DIMMER, command('light.stage_wash', 'level', 'set', { value: 0.001 })),
    ).toMatchObject({
      data: { brightness: 1 },
    });
    expect(
      serviceCallFor(DIMMER, command('light.stage_wash', 'level', 'set', { value: 0 })),
    ).toEqual({
      domain: 'light',
      service: 'turn_off',
    });
  });

  it('sets light colour within the light’s range', () => {
    expect(
      serviceCallFor(
        COLOR_LIGHT,
        command('light.uplights', 'color', 'setHs', { hue: 120, saturation: 0.25 }),
      ),
    ).toEqual({ domain: 'light', service: 'turn_on', data: { hs_color: [120, 25] } });
    expect(
      serviceCallFor(
        COLOR_LIGHT,
        command('light.uplights', 'color', 'setTemperature', { kelvin: 2700 }),
      ),
    ).toEqual({ domain: 'light', service: 'turn_on', data: { color_temp_kelvin: 2700 } });
    expect(() =>
      serviceCallFor(
        COLOR_LIGHT,
        command('light.uplights', 'color', 'setTemperature', { kelvin: 9000 }),
      ),
    ).toThrow(/between 2000 K and 6500 K/);
  });

  it('drives fans by percentage and preset', () => {
    expect(serviceCallFor(FAN, command('fan.baptistry', 'level', 'set', { value: 0.66 }))).toEqual({
      domain: 'fan',
      service: 'set_percentage',
      data: { percentage: 66 },
    });
    expect(
      serviceCallFor(FAN, command('fan.baptistry', 'source-select', 'select', { option: 'auto' })),
    ).toEqual({
      domain: 'fan',
      service: 'set_preset_mode',
      data: { preset_mode: 'auto' },
    });
  });

  it('drives media players', () => {
    const call = (capability: CapabilityType, action: string, params = {}) =>
      serviceCallFor(SPEAKER, command('media_player.lobby', capability, action, params));
    expect(call('transport', 'next')).toEqual({
      domain: 'media_player',
      service: 'media_next_track',
    });
    expect(call('level', 'set', { value: 0.25 })).toMatchObject({
      service: 'volume_set',
      data: { volume_level: 0.25 },
    });
    expect(call('mute', 'toggle')).toMatchObject({
      service: 'volume_mute',
      data: { is_volume_muted: true },
    });
    expect(call('source-select', 'select', { option: 'Line in' })).toMatchObject({
      service: 'select_source',
      data: { source: 'Line in' },
    });
    expect(() => call('source-select', 'select', { option: 'Radio' })).toThrow(/No option/);
  });

  it('sets thermostats, checking modes and the temperature range', () => {
    const call = (action: string, params: object) =>
      serviceCallFor(THERMOSTAT, command('climate.auditorium', 'climate', action, params));
    expect(call('setMode', { mode: 'cool' })).toEqual({
      domain: 'climate',
      service: 'set_hvac_mode',
      data: { hvac_mode: 'cool' },
    });
    expect(() => call('setMode', { mode: 'dry' })).toThrow(/No mode/);
    expect(call('setTarget', { target: 70 })).toMatchObject({
      service: 'set_temperature',
      data: { temperature: 70 },
    });
    expect(() => call('setTarget', { target: 100 })).toThrow(/between 45°F and 92°F/);
    expect(call('setTarget', { targetLow: 66, targetHigh: 74 })).toMatchObject({
      data: { target_temp_low: 66, target_temp_high: 74 },
    });
    expect(() => call('setTarget', { targetLow: 74, targetHigh: 66 })).toThrow(/above/);
  });

  it('sets numbers within their range', () => {
    const state = hass('input_number.target', '70', { min: 60, max: 80 });
    expect(
      serviceCallFor(state, command('input_number.target', 'number', 'set', { value: 72 })),
    ).toEqual({
      domain: 'input_number',
      service: 'set_value',
      data: { value: 72 },
    });
    expect(() =>
      serviceCallFor(state, command('input_number.target', 'number', 'set', { value: 90 })),
    ).toThrow(/between 60 and 80/);
  });

  it('sets text within its length limits', () => {
    const state = hass('input_text.welcome', '', { min: 0, max: 5 });
    expect(
      serviceCallFor(state, command('input_text.welcome', 'text', 'set', { value: 'Hi' })),
    ).toEqual({
      domain: 'input_text',
      service: 'set_value',
      data: { value: 'Hi' },
    });
    expect(() =>
      serviceCallFor(state, command('input_text.welcome', 'text', 'set', { value: 'Too long' })),
    ).toThrow(/at most 5/);
  });

  it('selects input_select options that exist', () => {
    const state = hass('input_select.mode', 'Day', { options: ['Day', 'Night'] });
    expect(
      serviceCallFor(
        state,
        command('input_select.mode', 'source-select', 'select', { option: 'Night' }),
      ),
    ).toEqual({ domain: 'input_select', service: 'select_option', data: { option: 'Night' } });
  });

  it('sets dates and times in the form each domain expects', () => {
    const both = hass('input_datetime.away', '2026-12-18 08:15:21', {
      has_date: true,
      has_time: true,
    });
    const timeOnly = hass('input_datetime.start', '09:00:00', { has_date: false, has_time: true });
    const set = (state: HassState, value: string) =>
      serviceCallFor(state, command(state.entity_id, 'datetime', 'set', { value }));

    expect(set(both, '2026-12-20T09:30')).toEqual({
      domain: 'input_datetime',
      service: 'set_datetime',
      data: { datetime: '2026-12-20 09:30:00' },
    });
    expect(() => set(both, '09:30')).toThrow(/date and a time/);
    expect(set(timeOnly, '10:15')).toMatchObject({ data: { time: '10:15:00' } });
    expect(set(hass('date.next', '2026-12-20'), '2026-12-27')).toEqual({
      domain: 'date',
      service: 'set_value',
      data: { date: '2026-12-27' },
    });
    expect(set(hass('time.wake', '06:00:00'), '06:30')).toEqual({
      domain: 'time',
      service: 'set_value',
      data: { time: '06:30:00' },
    });
    expect(set(hass('datetime.alarm', 'unknown'), '2026-12-20T14:30:00Z')).toEqual({
      domain: 'datetime',
      service: 'set_value',
      data: { datetime: '2026-12-20T14:30:00Z' },
    });
  });
});
