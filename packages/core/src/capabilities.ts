/**
 * The capability catalog: the shared vocabulary between drivers, the server and panels.
 *
 * Each capability declares Zod schemas for its static metadata, its live state and the
 * parameters of each action. TypeScript types are inferred from the schemas, so the runtime
 * validation and the static types cannot drift apart.
 *
 * Capabilities come in three kinds:
 * - `state`: has live state held in the server's state store (level, mute, clock, ...)
 * - `momentary`: has actions but no state (trigger)
 * - `telemetry`: high-rate, lossy values that bypass the state store (meter)
 */
import { z } from 'zod';

const NoParams = z.strictObject({});
const NoMeta = z.strictObject({});

// --- level: a fader position --------------------------------------------------------------

const LevelMeta = z.strictObject({
  /** True if the driver reports `db` alongside the normalized position. */
  hasDb: z.boolean().optional(),
});
const LevelState = z.strictObject({
  /** Normalized fader position, 0 (bottom) to 1 (top). */
  value: z.number().min(0).max(1),
  /** The device's own dB value for this position, when it reports one. */
  db: z.number().optional(),
});
const LevelActions = {
  set: z.strictObject({ value: z.number().min(0).max(1) }),
};

// --- mute ---------------------------------------------------------------------------------

const MuteState = z.strictObject({ muted: z.boolean() });
const MuteActions = {
  set: z.strictObject({ muted: z.boolean() }),
  toggle: NoParams,
};

// --- power ----------------------------------------------------------------------------------

export const PowerStates = [
  'on',
  'off',
  'standby',
  'turning-on',
  'turning-off',
  'unknown',
] as const;
const PowerMeta = z.strictObject({
  /** True if the device has a standby state distinct from off. */
  standby: z.boolean().optional(),
});
const PowerState = z.strictObject({ state: z.enum(PowerStates) });
const PowerActions = {
  set: z.strictObject({ state: z.enum(['on', 'off', 'standby']) }),
  toggle: NoParams,
};

// --- source-select ----------------------------------------------------------------------------

const SourceOption = z.strictObject({ id: z.string().min(1), label: z.string() });
/** Options live in state, not metadata, because devices such as a Videohub rename them live. */
const SourceSelectState = z.strictObject({
  selected: z.string().nullable(),
  options: z.array(SourceOption),
});
const SourceSelectActions = {
  select: z.strictObject({ option: z.string().min(1) }),
};

// --- transport --------------------------------------------------------------------------------

export const TransportActionNames = ['play', 'pause', 'stop', 'next', 'previous'] as const;
const TransportMeta = z.strictObject({
  /** The actions this device supports; panels hide the rest. Omitted means all. */
  actions: z.array(z.enum(TransportActionNames)).optional(),
});
const TransportState = z.strictObject({ state: z.enum(['playing', 'paused', 'stopped']) });
const TransportActions = {
  play: NoParams,
  pause: NoParams,
  stop: NoParams,
  next: NoParams,
  previous: NoParams,
};

// --- trigger: fire-and-forget (cut, auto, macro, cue) -----------------------------------------

const TriggerActions = { fire: NoParams };

// --- now-playing ------------------------------------------------------------------------------

/** Track metadata. Position and duration live on a `clock` of kind `playhead`. */
const NowPlayingState = z.strictObject({
  title: z.string().optional(),
  artist: z.string().optional(),
  album: z.string().optional(),
  artworkUrl: z.string().optional(),
});

// --- status: read-only text with a severity ---------------------------------------------------

const StatusState = z.strictObject({
  value: z.string(),
  severity: z.enum(['ok', 'warning', 'error']),
});

// --- clock: anything that shows time ----------------------------------------------------------

export const ClockKinds = ['countdown', 'countup', 'time-of-day', 'playhead', 'timecode'] as const;
const ClockMeta = z.strictObject({
  /** True if start/stop/reset/setDuration are supported (e.g. a ProPresenter timer). */
  controllable: z.boolean().optional(),
  /** The driver re-sends state when the device drifts from the prediction by more than this. */
  toleranceMs: z.number().positive().optional(),
});
/**
 * A clock is sent as a reference point plus a direction, not as a stream of ticks:
 * the current value is `ms + rate * (now - at)`. Drivers re-send on start, stop, seek,
 * or when the device drifts from the prediction by more than `toleranceMs`.
 */
const ClockState = z.strictObject({
  kind: z.enum(ClockKinds),
  /** The clock's value, in milliseconds, at time `at`. */
  ms: z.number(),
  /** Server time (epoch milliseconds) at which `ms` was the value. */
  at: z.number(),
  /** -1 counting down, 0 stopped, 1 counting up. */
  rate: z.union([z.literal(-1), z.literal(0), z.literal(1)]),
  durationMs: z.number().nonnegative().optional(),
  /** Frames per second, for timecode display. */
  fps: z.number().positive().optional(),
  /** A countdown that has passed zero. */
  overrun: z.boolean().optional(),
});
const ClockActions = {
  start: NoParams,
  stop: NoParams,
  reset: NoParams,
  setDuration: z.strictObject({ ms: z.number().int().nonnegative() }),
};

// --- meter: high-rate audio levels (telemetry) ------------------------------------------------

const MeterMeta = z.strictObject({
  /** One label per value in each telemetry frame, e.g. ["L", "R"]. */
  channels: z.array(z.string()).min(1),
  unit: z.enum(['dBFS', 'dBu', 'dB']),
  range: z.strictObject({ min: z.number(), max: z.number() }),
});
/** A meter frame is one number per channel, in `unit`. */
export const MeterFrame = z.array(z.number());

// --- switch: a plain on/off flag that is not a device's power ---------------------------------

const SwitchState = z.strictObject({ on: z.boolean() });
const SwitchActions = {
  set: z.strictObject({ on: z.boolean() }),
  toggle: NoParams,
};

// --- sensor: a read-only reading --------------------------------------------------------------

const SensorMeta = z.strictObject({
  /** Unit of a numeric reading, e.g. "°F", "%", "W". */
  unit: z.string().optional(),
  /** What the reading measures, e.g. "temperature", "door", "motion". Free text. */
  deviceClass: z.string().optional(),
});
/** `null` means the device has no reading right now. */
const SensorState = z.strictObject({
  value: z.union([z.number(), z.string(), z.boolean(), z.null()]),
});

// --- number: a settable value in a range ------------------------------------------------------

const NumberMeta = z.strictObject({
  min: z.number(),
  max: z.number(),
  step: z.number().positive().optional(),
  unit: z.string().optional(),
});
const NumberState = z.strictObject({ value: z.number() });
/** The driver rejects values outside the entity's `min`..`max` with `invalid_params`. */
const NumberActions = {
  set: z.strictObject({ value: z.number() }),
};

// --- text: a settable string ------------------------------------------------------------------

const TextMeta = z.strictObject({
  minLength: z.number().int().nonnegative().optional(),
  maxLength: z.number().int().positive().optional(),
  /** A regular expression the value must match, as the device states it. */
  pattern: z.string().optional(),
  /** Panels mask the value. */
  password: z.boolean().optional(),
});
const TextState = z.strictObject({ value: z.string() });
const TextActions = {
  set: z.strictObject({ value: z.string() }),
};

// --- datetime: a settable date, time of day, or both ------------------------------------------

const DATE = '\\d{4}-\\d{2}-\\d{2}';
const TIME = '\\d{2}:\\d{2}(?::\\d{2})?';
const OFFSET = '(?:Z|[+-]\\d{2}:\\d{2})?';
/**
 * `YYYY-MM-DD`, `HH:MM[:SS]`, or `YYYY-MM-DDTHH:MM[:SS]` with an optional UTC offset. Without
 * an offset a date and time is in the device's local time zone.
 */
export const DateTimeValue = z
  .string()
  .regex(new RegExp(`^(?:${DATE}|${TIME}|${DATE}T${TIME}${OFFSET})$`), 'must be ISO 8601');
const DateTimeMeta = z.strictObject({ hasDate: z.boolean(), hasTime: z.boolean() });
const DateTimeState = z.strictObject({ value: DateTimeValue.nullable() });
const DateTimeActions = {
  set: z.strictObject({ value: DateTimeValue }),
};

// --- climate: a thermostat --------------------------------------------------------------------

const ClimateMeta = z.strictObject({
  /** Temperature unit, e.g. "°F". */
  unit: z.string(),
  min: z.number(),
  max: z.number(),
  step: z.number().positive().optional(),
  /** Operating modes, e.g. ["off", "heat", "cool", "heat_cool"]. */
  modes: z.array(z.string().min(1)),
  /** True if the device takes a single target temperature. */
  target: z.boolean().optional(),
  /** True if the device takes a low and high target (heat and cool together). */
  targetRange: z.boolean().optional(),
});
const ClimateState = z.strictObject({
  mode: z.string(),
  /** What the device is doing now, e.g. "heating", "idle". */
  action: z.string().optional(),
  current: z.number().optional(),
  target: z.number().optional(),
  targetLow: z.number().optional(),
  targetHigh: z.number().optional(),
  humidity: z.number().optional(),
});
const ClimateActions = {
  setMode: z.strictObject({ mode: z.string().min(1) }),
  setTarget: z.union([
    z.strictObject({ target: z.number() }),
    z.strictObject({ targetLow: z.number(), targetHigh: z.number() }),
  ]),
};

// --- color: a light's colour ------------------------------------------------------------------

export const ColorModes = ['temperature', 'hs'] as const;
const ColorMeta = z.strictObject({
  /** `temperature`: white in kelvin; `hs`: hue and saturation. */
  modes: z.array(z.enum(ColorModes)).min(1),
  minKelvin: z.number().positive().optional(),
  maxKelvin: z.number().positive().optional(),
});
const ColorState = z.strictObject({
  mode: z.enum(ColorModes).nullable(),
  kelvin: z.number().positive().optional(),
  /** 0–360 degrees. */
  hue: z.number().min(0).max(360).optional(),
  /** 0–1. */
  saturation: z.number().min(0).max(1).optional(),
});
const ColorActions = {
  setTemperature: z.strictObject({ kelvin: z.number().positive() }),
  setHs: z.strictObject({
    hue: z.number().min(0).max(360),
    saturation: z.number().min(0).max(1),
  }),
};

// --- catalog ----------------------------------------------------------------------------------

type ActionSchemas = Record<string, z.ZodType>;

interface CapabilityDefinition {
  kind: 'state' | 'momentary' | 'telemetry';
  meta: z.ZodType;
  state: z.ZodType | null;
  actions: ActionSchemas;
}

export const CAPABILITIES = {
  level: { kind: 'state', meta: LevelMeta, state: LevelState, actions: LevelActions },
  mute: { kind: 'state', meta: NoMeta, state: MuteState, actions: MuteActions },
  power: { kind: 'state', meta: PowerMeta, state: PowerState, actions: PowerActions },
  'source-select': {
    kind: 'state',
    meta: NoMeta,
    state: SourceSelectState,
    actions: SourceSelectActions,
  },
  transport: {
    kind: 'state',
    meta: TransportMeta,
    state: TransportState,
    actions: TransportActions,
  },
  trigger: { kind: 'momentary', meta: NoMeta, state: null, actions: TriggerActions },
  'now-playing': { kind: 'state', meta: NoMeta, state: NowPlayingState, actions: {} },
  status: { kind: 'state', meta: NoMeta, state: StatusState, actions: {} },
  clock: { kind: 'state', meta: ClockMeta, state: ClockState, actions: ClockActions },
  meter: { kind: 'telemetry', meta: MeterMeta, state: null, actions: {} },
  switch: { kind: 'state', meta: NoMeta, state: SwitchState, actions: SwitchActions },
  sensor: { kind: 'state', meta: SensorMeta, state: SensorState, actions: {} },
  number: { kind: 'state', meta: NumberMeta, state: NumberState, actions: NumberActions },
  text: { kind: 'state', meta: TextMeta, state: TextState, actions: TextActions },
  datetime: { kind: 'state', meta: DateTimeMeta, state: DateTimeState, actions: DateTimeActions },
  climate: { kind: 'state', meta: ClimateMeta, state: ClimateState, actions: ClimateActions },
  color: { kind: 'state', meta: ColorMeta, state: ColorState, actions: ColorActions },
} as const satisfies Record<string, CapabilityDefinition>;

type Catalog = typeof CAPABILITIES;

export type CapabilityType = keyof Catalog;
export const CAPABILITY_TYPES = Object.keys(CAPABILITIES) as CapabilityType[];

/** Capabilities whose live value is kept in the state store. */
export type StatefulCapabilityType = {
  [C in CapabilityType]: Catalog[C]['state'] extends z.ZodType ? C : never;
}[CapabilityType];

export type TelemetryCapabilityType = {
  [C in CapabilityType]: Catalog[C]['kind'] extends 'telemetry' ? C : never;
}[CapabilityType];

export type CapabilityMeta<C extends CapabilityType> = z.infer<Catalog[C]['meta']>;
export type CapabilityState<C extends StatefulCapabilityType> =
  Catalog[C]['state'] extends z.ZodType ? z.infer<Catalog[C]['state']> : never;
export type CapabilityActionName<C extends CapabilityType> = keyof Catalog[C]['actions'] & string;
export type CapabilityActionParams<
  C extends CapabilityType,
  A extends CapabilityActionName<C>,
> = Catalog[C]['actions'][A] extends z.ZodType ? z.infer<Catalog[C]['actions'][A]> : never;

export type PowerStateValue = (typeof PowerStates)[number];
export type ClockKind = (typeof ClockKinds)[number];
export type ClockState = CapabilityState<'clock'>;

export function isCapabilityType(value: string): value is CapabilityType {
  return Object.hasOwn(CAPABILITIES, value);
}

export function isStatefulCapability(type: CapabilityType): type is StatefulCapabilityType {
  return CAPABILITIES[type].state !== null;
}

export function isTelemetryCapability(type: CapabilityType): type is TelemetryCapabilityType {
  return CAPABILITIES[type].kind === 'telemetry';
}

/** The current value of a clock at `now` (epoch milliseconds). */
export function clockValueAt(clock: ClockState, now: number): number {
  return clock.ms + clock.rate * (now - clock.at);
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

function check<T>(schema: z.ZodType, input: unknown): ValidationResult<T> {
  const result = schema.safeParse(input);
  return result.success
    ? { ok: true, value: result.data as T }
    : { ok: false, error: z.prettifyError(result.error) };
}

export function validateCapabilityMeta(
  type: CapabilityType,
  meta: unknown,
): ValidationResult<unknown> {
  return check(CAPABILITIES[type].meta, meta ?? {});
}

export function validateCapabilityState(
  type: CapabilityType,
  state: unknown,
): ValidationResult<unknown> {
  const schema = CAPABILITIES[type].state;
  if (schema === null) return { ok: false, error: `Capability "${type}" has no state` };
  return check(schema, state);
}

/** Validate an action's parameters. A missing `params` is treated as `{}`. */
export function validateActionParams(
  type: CapabilityType,
  action: string,
  params: unknown,
): ValidationResult<unknown> {
  const actions: ActionSchemas = CAPABILITIES[type].actions;
  if (!Object.hasOwn(actions, action)) {
    return { ok: false, error: `Capability "${type}" has no action "${action}"` };
  }
  return check(actions[action]!, params ?? {});
}

export function validateMeterFrame(values: unknown): ValidationResult<number[]> {
  return check(MeterFrame, values);
}
