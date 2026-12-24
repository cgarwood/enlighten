/**
 * How Home Assistant entities become Enlighten entities, and Enlighten commands become Home
 * Assistant service calls. Pure functions, so they can be tested against recorded states.
 *
 * The Home Assistant entity id (`light.stage_wash`) is used as the entity key unchanged: Home
 * Assistant ids are already lowercase `domain.object_id`, which is a valid key.
 *
 * Feature bits and attribute names are from the Home Assistant developer docs for each entity
 * domain (2026.12). Attributes an integration leaves out are treated as absent, never guessed.
 */
import {
  DriverError,
  type Availability,
  type CapabilityState,
  type LocalCommand,
  type LocalEntityDefinition,
  type StatefulCapabilityType,
} from '@enlighten/core';

/** One entity's state as Home Assistant sends it in `get_states` and `state_changed`. */
export interface HassState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_updated?: string;
}

export interface ServiceCall {
  domain: string;
  service: string;
  data?: Record<string, unknown>;
}

export type CapabilityUpdate = {
  [C in StatefulCapabilityType]: { capability: C; state: CapabilityState<C> };
}[StatefulCapabilityType];

export interface EntityDescription {
  definition: LocalEntityDefinition;
  /** Capability states to report. A capability whose value Home Assistant doesn't know is left out. */
  states: CapabilityUpdate[];
  availability: Availability;
}

export const SUPPORTED_DOMAINS = [
  'binary_sensor',
  'sensor',
  'switch',
  'input_boolean',
  'light',
  'fan',
  'climate',
  'media_player',
  'input_number',
  'number',
  'input_text',
  'input_select',
  'input_datetime',
  'date',
  'time',
  'datetime',
] as const;
type Domain = (typeof SUPPORTED_DOMAINS)[number];

export function domainOf(entityId: string): string {
  return entityId.slice(0, entityId.indexOf('.'));
}

function isSupportedDomain(domain: string): domain is Domain {
  return (SUPPORTED_DOMAINS as readonly string[]).includes(domain);
}

// Feature bits (`supported_features`).
const FAN = { setSpeed: 1, presetMode: 8 };
const CLIMATE = { target: 1, targetRange: 2 };
const MEDIA = {
  pause: 1,
  seek: 2,
  volumeSet: 4,
  volumeMute: 8,
  previous: 16,
  next: 32,
  turnOn: 128,
  turnOff: 256,
  selectSource: 2048,
  stop: 4096,
  play: 16384,
};

const UNAVAILABLE = 'unavailable';
const UNKNOWN = 'unknown';

// --- attribute helpers ------------------------------------------------------------------------

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v !== '') : [];
const has = (attrs: Record<string, unknown>, bit: number): boolean =>
  ((num(attrs.supported_features) ?? 0) & bit) !== 0;

/** Drop keys whose value is undefined, so states match their strict schemas exactly. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

function parseNumber(state: string): number | undefined {
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(state)) return undefined;
  const value = Number(state);
  return Number.isFinite(value) ? value : undefined;
}

function onOff(state: string): boolean | undefined {
  if (state === 'on') return true;
  if (state === 'off') return false;
  return undefined;
}

function powerOf(state: string): CapabilityState<'power'> {
  if (state === 'off') return { state: 'off' };
  if (state === 'standby') return { state: 'standby' };
  if (state === UNKNOWN || state === UNAVAILABLE) return { state: 'unknown' };
  return { state: 'on' };
}

function options(list: string[], selected: string | undefined): CapabilityState<'source-select'> {
  return {
    selected: selected !== undefined && list.includes(selected) ? selected : null,
    options: list.map((option) => ({ id: option, label: option })),
  };
}

/** Resolve a relative URL (Home Assistant's `entity_picture`) against the server's address. */
function absoluteUrl(path: string | undefined, baseUrl: string): string | undefined {
  if (path === undefined) return undefined;
  try {
    return new URL(path, baseUrl).href;
  } catch {
    return undefined;
  }
}

// --- date and time ----------------------------------------------------------------------------

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const TIME_ONLY = /^\d{2}:\d{2}(:\d{2})?$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(Z|[+-]\d{2}:\d{2})?$/;

function dateTimeKind(domain: Domain, attrs: Record<string, unknown>) {
  switch (domain) {
    case 'date':
      return { hasDate: true, hasTime: false };
    case 'time':
      return { hasDate: false, hasTime: true };
    case 'datetime':
      return { hasDate: true, hasTime: true };
    default:
      return { hasDate: attrs.has_date === true, hasTime: attrs.has_time === true };
  }
}

/** Home Assistant's `2026-12-18 08:15:21` becomes `2026-12-18T08:15:21`. */
function normalizeDateTime(state: string): string | null {
  if (DATE_ONLY.test(state) || TIME_ONLY.test(state)) return state;
  const match = DATE_TIME.exec(state);
  if (!match) return null;
  return `${match[1]}T${match[2]}${match[3] ?? ''}`;
}

// --- describe ---------------------------------------------------------------------------------

/**
 * Describe a Home Assistant entity in Enlighten's terms, or return null for a domain this
 * driver doesn't support. `baseUrl` is the Home Assistant address, for artwork links.
 */
export function describeEntity(hass: HassState, baseUrl: string): EntityDescription | null {
  const domain = domainOf(hass.entity_id);
  if (!isSupportedDomain(domain)) return null;

  const attrs = hass.attributes ?? {};
  const raw = hass.state;
  const unavailable = raw === UNAVAILABLE;
  const known = !unavailable && raw !== UNKNOWN;
  const capabilities: LocalEntityDefinition['capabilities'] = {};
  const states: CapabilityUpdate[] = [];
  const report = (update: CapabilityUpdate) => states.push(update);

  switch (domain) {
    case 'binary_sensor': {
      capabilities.sensor = compact({ deviceClass: str(attrs.device_class) });
      report({ capability: 'sensor', state: { value: known ? (onOff(raw) ?? null) : null } });
      break;
    }

    case 'sensor': {
      capabilities.sensor = compact({
        unit: str(attrs.unit_of_measurement),
        deviceClass: str(attrs.device_class),
      });
      report({
        capability: 'sensor',
        state: { value: known ? (parseNumber(raw) ?? raw) : null },
      });
      break;
    }

    case 'switch':
    case 'input_boolean': {
      capabilities.switch = {};
      const on = onOff(raw);
      if (on !== undefined) report({ capability: 'switch', state: { on } });
      break;
    }

    case 'light': {
      const modes = strings(attrs.supported_color_modes);
      const dimmable = modes.some((mode) => mode !== 'onoff');
      const temperature = modes.includes('color_temp');
      const hs = modes.some((mode) => ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'].includes(mode));

      capabilities.power = {};
      if (dimmable) capabilities.level = {};
      if (temperature || hs) {
        capabilities.color = compact({
          modes: [...(temperature ? ['temperature' as const] : []), ...(hs ? ['hs' as const] : [])],
          minKelvin: num(attrs.min_color_temp_kelvin),
          maxKelvin: num(attrs.max_color_temp_kelvin),
        });
      }

      if (known) {
        report({ capability: 'power', state: powerOf(raw) });
        if (dimmable) {
          const brightness = raw === 'on' ? (num(attrs.brightness) ?? 0) : 0;
          report({ capability: 'level', state: { value: clamp01(brightness / 255) } });
        }
        if (temperature || hs) report({ capability: 'color', state: lightColor(attrs) });
      } else if (raw === UNKNOWN) {
        report({ capability: 'power', state: { state: 'unknown' } });
      }
      break;
    }

    case 'fan': {
      const speed = has(attrs, FAN.setSpeed);
      const presets = has(attrs, FAN.presetMode) ? strings(attrs.preset_modes) : [];
      capabilities.power = {};
      if (speed) capabilities.level = {};
      if (presets.length > 0) capabilities['source-select'] = {};

      if (known) {
        report({ capability: 'power', state: powerOf(raw) });
        if (speed) {
          const percentage = raw === 'on' ? (num(attrs.percentage) ?? 0) : 0;
          report({ capability: 'level', state: { value: clamp01(percentage / 100) } });
        }
        if (presets.length > 0) {
          report({
            capability: 'source-select',
            state: options(presets, str(attrs.preset_mode)),
          });
        }
      } else if (raw === UNKNOWN) {
        report({ capability: 'power', state: { state: 'unknown' } });
      }
      break;
    }

    case 'climate': {
      capabilities.climate = compact({
        unit: str(attrs.temperature_unit) ?? '°C',
        min: num(attrs.min_temp) ?? 7,
        max: num(attrs.max_temp) ?? 35,
        step: num(attrs.target_temp_step),
        modes: strings(attrs.hvac_modes),
        target: has(attrs, CLIMATE.target) || undefined,
        targetRange: has(attrs, CLIMATE.targetRange) || undefined,
      });
      if (known) {
        report({
          capability: 'climate',
          state: compact({
            mode: raw,
            action: str(attrs.hvac_action),
            current: num(attrs.current_temperature),
            target: num(attrs.temperature),
            targetLow: num(attrs.target_temp_low),
            targetHigh: num(attrs.target_temp_high),
            humidity: num(attrs.current_humidity),
          }),
        });
      }
      break;
    }

    case 'media_player':
      describeMediaPlayer(hass, baseUrl, capabilities, report);
      break;

    case 'input_number':
    case 'number': {
      capabilities.number = compact({
        min: num(attrs.min) ?? 0,
        max: num(attrs.max) ?? 100,
        step: num(attrs.step),
        unit: str(attrs.unit_of_measurement),
      });
      const value = parseNumber(raw);
      if (value !== undefined) report({ capability: 'number', state: { value } });
      break;
    }

    case 'input_text': {
      capabilities.text = compact({
        minLength: num(attrs.min),
        maxLength: num(attrs.max) || undefined,
        pattern: str(attrs.pattern),
        password: attrs.mode === 'password' || undefined,
      });
      // Home Assistant shows an empty or never-set value as "unknown".
      if (!unavailable) report({ capability: 'text', state: { value: known ? raw : '' } });
      break;
    }

    case 'input_select': {
      capabilities['source-select'] = {};
      if (!unavailable) {
        report({
          capability: 'source-select',
          state: options(strings(attrs.options), known ? raw : undefined),
        });
      }
      break;
    }

    case 'input_datetime':
    case 'date':
    case 'time':
    case 'datetime': {
      capabilities.datetime = dateTimeKind(domain, attrs);
      if (!unavailable) {
        report({ capability: 'datetime', state: { value: known ? normalizeDateTime(raw) : null } });
      }
      break;
    }
  }

  return {
    definition: {
      key: hass.entity_id,
      name: str(attrs.friendly_name) ?? hass.entity_id,
      capabilities,
    },
    states,
    availability: unavailable
      ? { online: false, reason: 'Unavailable in Home Assistant' }
      : { online: true },
  };
}

function lightColor(attrs: Record<string, unknown>): CapabilityState<'color'> {
  const mode = str(attrs.color_mode);
  if (mode === 'color_temp') {
    const kelvin = num(attrs.color_temp_kelvin);
    return compact({ mode: 'temperature', kelvin: kelvin && kelvin > 0 ? kelvin : undefined });
  }
  if (mode !== undefined && ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'].includes(mode)) {
    const hs = Array.isArray(attrs.hs_color) ? attrs.hs_color : [];
    const hue = num(hs[0]);
    const saturation = num(hs[1]);
    return compact({
      mode: 'hs',
      hue: hue === undefined ? undefined : Math.min(360, Math.max(0, hue)),
      saturation: saturation === undefined ? undefined : clamp01(saturation / 100),
    });
  }
  return { mode: null };
}

function describeMediaPlayer(
  hass: HassState,
  baseUrl: string,
  capabilities: LocalEntityDefinition['capabilities'],
  report: (update: CapabilityUpdate) => void,
): void {
  const attrs = hass.attributes ?? {};
  const raw = hass.state;
  const known = raw !== UNAVAILABLE && raw !== UNKNOWN;
  const transportActions = (
    [
      ['play', MEDIA.play],
      ['pause', MEDIA.pause],
      ['stop', MEDIA.stop],
      ['next', MEDIA.next],
      ['previous', MEDIA.previous],
    ] as const
  )
    .filter(([, bit]) => has(attrs, bit))
    .map(([action]) => action);
  const sources = has(attrs, MEDIA.selectSource) ? strings(attrs.source_list) : [];

  const power = has(attrs, MEDIA.turnOn) || has(attrs, MEDIA.turnOff);
  const volume = has(attrs, MEDIA.volumeSet);
  const mute = has(attrs, MEDIA.volumeMute);
  const transport = transportActions.length > 0;

  if (power) capabilities.power = {};
  if (volume) capabilities.level = {};
  if (mute) capabilities.mute = {};
  if (transport) {
    capabilities.transport = { actions: transportActions };
    capabilities['now-playing'] = {};
    capabilities.clock = {};
  }
  if (sources.length > 0) capabilities['source-select'] = {};
  // An entity with none of these is still listed, so its availability shows.
  if (Object.keys(capabilities).length === 0) capabilities.status = {};

  if (!known) {
    if (power && raw === UNKNOWN) report({ capability: 'power', state: { state: 'unknown' } });
    return;
  }

  if (power) report({ capability: 'power', state: powerOf(raw) });
  const volumeLevel = num(attrs.volume_level);
  if (volume && volumeLevel !== undefined) {
    report({ capability: 'level', state: { value: clamp01(volumeLevel) } });
  }
  if (mute && typeof attrs.is_volume_muted === 'boolean') {
    report({ capability: 'mute', state: { muted: attrs.is_volume_muted } });
  }
  if (transport) {
    const playing = raw === 'playing';
    report({
      capability: 'transport',
      state: { state: playing ? 'playing' : raw === 'paused' ? 'paused' : 'stopped' },
    });
    report({
      capability: 'now-playing',
      state: compact({
        title: str(attrs.media_title),
        artist: str(attrs.media_artist) ?? str(attrs.media_album_artist),
        album: str(attrs.media_album_name),
        artworkUrl: absoluteUrl(str(attrs.entity_picture), baseUrl),
      }),
    });
    report({ capability: 'clock', state: playhead(attrs, playing) });
  }
  if (sources.length > 0) {
    report({ capability: 'source-select', state: options(sources, str(attrs.source)) });
  }
  if (capabilities.status) report({ capability: 'status', state: { value: raw, severity: 'ok' } });
}

/**
 * The playhead as a clock. The reference point is Home Assistant's own
 * `media_position_updated_at`, so the clock is only as right as the two machines' clocks agree.
 */
function playhead(attrs: Record<string, unknown>, playing: boolean): CapabilityState<'clock'> {
  const position = num(attrs.media_position);
  const updatedAt = Date.parse(str(attrs.media_position_updated_at) ?? '');
  const duration = num(attrs.media_duration);
  const durationMs = duration === undefined ? undefined : Math.round(duration * 1000);
  if (position === undefined || Number.isNaN(updatedAt)) {
    return compact({ kind: 'playhead', ms: 0, at: 0, rate: 0, durationMs });
  }
  return compact({
    kind: 'playhead',
    ms: Math.round(position * 1000),
    at: updatedAt,
    rate: playing ? 1 : 0,
    durationMs,
  });
}

// --- commands ---------------------------------------------------------------------------------

function unsupported(message = 'This entity can’t do that'): never {
  throw new DriverError('unsupported', message);
}

function invalid(message: string): never {
  throw new DriverError('invalid_params', message);
}

function inRange(value: number, min: number, max: number, unit = ''): void {
  if (value < min || value > max) invalid(`Must be between ${min}${unit} and ${max}${unit}`);
}

/**
 * The Home Assistant service call that carries out a command on an entity, given its current
 * state. Throws a `DriverError` when the command doesn't fit the entity. The capability and
 * action have already been checked against the entity's definition by the server.
 */
export function serviceCallFor(hass: HassState, command: LocalCommand): ServiceCall {
  const domain = domainOf(hass.entity_id);
  const attrs = hass.attributes ?? {};
  const call = (service: string, data?: Record<string, unknown>): ServiceCall =>
    data ? { domain, service, data } : { domain, service };

  switch (command.capability) {
    case 'power':
      if (command.action === 'toggle') return call('toggle');
      if (command.params.state === 'standby') unsupported('This entity has no standby');
      return call(command.params.state === 'on' ? 'turn_on' : 'turn_off');

    case 'switch':
      if (command.action === 'toggle') return call('toggle');
      return call(command.params.on ? 'turn_on' : 'turn_off');

    case 'level': {
      const value = command.params.value;
      if (domain === 'light') {
        if (value === 0) return call('turn_off');
        return call('turn_on', { brightness: Math.max(1, Math.round(value * 255)) });
      }
      if (domain === 'fan') return call('set_percentage', { percentage: Math.round(value * 100) });
      if (domain === 'media_player') return call('volume_set', { volume_level: value });
      return unsupported();
    }

    case 'mute': {
      const muted =
        command.action === 'toggle' ? attrs.is_volume_muted !== true : command.params.muted;
      return call('volume_mute', { is_volume_muted: muted });
    }

    case 'color':
      if (command.action === 'setTemperature') {
        const { kelvin } = command.params;
        const min = num(attrs.min_color_temp_kelvin);
        const max = num(attrs.max_color_temp_kelvin);
        if (min !== undefined && max !== undefined) inRange(kelvin, min, max, ' K');
        return call('turn_on', { color_temp_kelvin: Math.round(kelvin) });
      }
      return call('turn_on', {
        hs_color: [command.params.hue, command.params.saturation * 100],
      });

    case 'transport': {
      const services = {
        play: 'media_play',
        pause: 'media_pause',
        stop: 'media_stop',
        next: 'media_next_track',
        previous: 'media_previous_track',
      } as const;
      if (!Object.hasOwn(services, command.action)) {
        throw new DriverError('unsupported', `Can't ${command.action} this from Enlighten yet`);
      }
      return call(services[command.action as keyof typeof services]);
    }

    case 'source-select': {
      const option = command.params.option;
      const list =
        domain === 'fan'
          ? strings(attrs.preset_modes)
          : domain === 'media_player'
            ? strings(attrs.source_list)
            : strings(attrs.options);
      if (!list.includes(option)) invalid(`No option "${option}"`);
      if (domain === 'fan') return call('set_preset_mode', { preset_mode: option });
      if (domain === 'media_player') return call('select_source', { source: option });
      return call('select_option', { option });
    }

    case 'number': {
      const value = command.params.value;
      inRange(value, num(attrs.min) ?? 0, num(attrs.max) ?? 100);
      return call('set_value', { value });
    }

    case 'text': {
      const value = command.params.value;
      const min = num(attrs.min) ?? 0;
      const max = num(attrs.max);
      if (value.length < min) invalid(`Must be at least ${min} characters`);
      if (max && value.length > max) invalid(`Must be at most ${max} characters`);
      return call('set_value', { value });
    }

    case 'datetime':
      return dateTimeCall(domain, attrs, command.params.value, call);

    case 'climate': {
      if (command.action === 'setMode') {
        const mode = command.params.mode;
        if (!strings(attrs.hvac_modes).includes(mode)) invalid(`No mode "${mode}"`);
        return call('set_hvac_mode', { hvac_mode: mode });
      }
      const min = num(attrs.min_temp) ?? 7;
      const max = num(attrs.max_temp) ?? 35;
      const unit = str(attrs.temperature_unit) ?? '';
      const params = command.params;
      if ('target' in params) {
        if (!has(attrs, CLIMATE.target)) unsupported('This thermostat takes a low and high target');
        inRange(params.target, min, max, unit);
        return call('set_temperature', { temperature: params.target });
      }
      if (!has(attrs, CLIMATE.targetRange)) unsupported('This thermostat takes a single target');
      inRange(params.targetLow, min, max, unit);
      inRange(params.targetHigh, min, max, unit);
      if (params.targetLow > params.targetHigh) invalid('The low target is above the high one');
      return call('set_temperature', {
        target_temp_low: params.targetLow,
        target_temp_high: params.targetHigh,
      });
    }

    default:
      return unsupported();
  }
}

function dateTimeCall(
  domain: string,
  attrs: Record<string, unknown>,
  value: string,
  call: (service: string, data: Record<string, unknown>) => ServiceCall,
): ServiceCall {
  const { hasDate, hasTime } = dateTimeKind(domain as Domain, attrs);
  const withSeconds = (time: string) => (time.length === 5 ? `${time}:00` : time);

  if (hasDate && hasTime) {
    const match = DATE_TIME.exec(value);
    if (!match) invalid('Needs a date and a time, e.g. 2026-12-20T09:30');
    const [, date, time, offset] = match;
    if (domain === 'datetime') {
      return call('set_value', { datetime: `${date}T${withSeconds(time!)}${offset ?? ''}` });
    }
    if (offset) invalid('Give a local time, without a UTC offset');
    return call('set_datetime', { datetime: `${date} ${withSeconds(time!)}` });
  }
  if (hasDate) {
    if (!DATE_ONLY.test(value)) invalid('Needs a date, e.g. 2026-12-20');
    return domain === 'date'
      ? call('set_value', { date: value })
      : call('set_datetime', { date: value });
  }
  if (!TIME_ONLY.test(value)) invalid('Needs a time, e.g. 09:30');
  return domain === 'time'
    ? call('set_value', { time: withSeconds(value) })
    : call('set_datetime', { time: withSeconds(value) });
}
