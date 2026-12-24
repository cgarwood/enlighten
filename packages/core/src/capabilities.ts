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

export const TransportActionNames = [
  'play',
  'pause',
  'stop',
  'next',
  'previous',
  'seek',
  'shuffle',
  'repeat',
] as const;
/** `all` repeats the list (Spotify's "context"), `one` the track. */
export const RepeatModes = ['off', 'all', 'one'] as const;
const TransportMeta = z.strictObject({
  /**
   * The actions this device supports; panels hide the rest. Omitted means play, pause, stop,
   * next and previous; `seek`, `shuffle` and `repeat` are offered only when listed.
   */
  actions: z.array(z.enum(TransportActionNames)).optional(),
});
const TransportState = z.strictObject({
  state: z.enum(['playing', 'paused', 'stopped']),
  /** Reported by players that shuffle. */
  shuffle: z.boolean().optional(),
  /** Reported by players that repeat. */
  repeat: z.enum(RepeatModes).optional(),
});
const TransportActions = {
  play: NoParams,
  pause: NoParams,
  stop: NoParams,
  next: NoParams,
  previous: NoParams,
  /** Jump to a position in the track. The playhead `clock` shows where it is. */
  seek: z.strictObject({ ms: z.number().int().nonnegative() }),
  shuffle: z.strictObject({ on: z.boolean() }),
  repeat: z.strictObject({ mode: z.enum(RepeatModes) }),
};

// --- trigger: fire-and-forget (cut, auto, macro, cue) -----------------------------------------

const TriggerActions = { fire: NoParams };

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
  /** How panels show it by default: a slider, or − and + buttons with the value between. */
  mode: z.enum(['slider', 'stepper']).optional(),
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

// --- shared pieces: colours and pictures ------------------------------------------------------

/** A display colour, `#rrggbb`. */
export const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be #rrggbb');

/**
 * A picture the device serves, such as a slide thumbnail: a path the driver understands,
 * fetched through the server at `/api/devices/<device>/assets/<path>` (see `assetUrl`), so
 * panels never talk to the device. Drivers put a version in the path whenever the picture can
 * change, because the server and browsers cache assets by path.
 */
export const AssetPath = z
  .string()
  .max(500)
  .regex(
    /^[A-Za-z0-9_~-][A-Za-z0-9._~-]*(\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$/,
    'not an asset path',
  );

// --- now-playing ------------------------------------------------------------------------------

/** Track metadata. Position and duration live on a `clock` of kind `playhead`. */
const NowPlayingState = z.strictObject({
  title: z.string().optional(),
  artist: z.string().optional(),
  album: z.string().optional(),
  /** A picture on another server; prefer `image`, which panels load through Enlighten. */
  artworkUrl: z.string().optional(),
  /** The artwork as an asset path the driver serves (see `AssetPath`). */
  image: AssetPath.optional(),
});

// --- sequence: a position in an ordered list ----------------------------------------------------

/** One entry of a sequence: a slide, a playlist item, a cue. */
export const SequenceItem = z.strictObject({
  /** Stable within the list; sent back with `go` so a stale panel can't hit the wrong item. */
  id: z.string().min(1).max(200),
  label: z.string().max(500),
  /** The section the item belongs to, e.g. "Verse 1"; consecutive items share it. */
  group: z.string().max(200).optional(),
  color: HexColor.optional(),
  /** Longer text, e.g. a slide's words. */
  text: z.string().max(4000).optional(),
  image: AssetPath.optional(),
  /** False when the item can't be gone to, e.g. a disabled slide. */
  enabled: z.boolean().optional(),
  /** A heading between items (a playlist header), not an item itself. */
  header: z.boolean().optional(),
});

const SequenceMeta = z.strictObject({
  /** False if the device can only step with next and previous. */
  goTo: z.boolean().optional(),
});
/**
 * Where a list is: slides of the presentation on screen, items of the active playlist. Not
 * presentation-specific: a lighting cue list or a media playlist has the same shape.
 */
const SequenceState = z.strictObject({
  /** The live item's index in `items` (or in the device's list), 0-based; null when none is. */
  index: z.number().int().nonnegative().nullable(),
  /** How many items there are; null if the device doesn't say. */
  count: z.number().int().nonnegative().nullable(),
  /** What the list is, e.g. the presentation's or playlist's name. */
  title: z.string().max(500).optional(),
  /** The items, when the device lists them. */
  items: z.array(SequenceItem).max(5_000).optional(),
});
const SequenceActions = {
  next: NoParams,
  previous: NoParams,
  /** Go to an item. With `id`, the driver refuses if that item is no longer at `index`. */
  go: z.strictObject({
    index: z.number().int().nonnegative(),
    id: z.string().min(1).max(200).optional(),
  }),
};

// --- browse: a tree of things to pick from, read on demand ------------------------------------

/**
 * A library, playlists, a media bin: too large or too rarely needed to keep in live state, so
 * panels ask the driver for one level at a time (see browse.ts and the `browse` message).
 * Firing an item is a command, so it is checked and logged like any other.
 */
const BrowseActions = {
  fire: z.strictObject({ path: z.string().min(1).max(1_000) }),
};

// --- message: text with fields, shown on screen and hidden again -------------------------------

const MessageField = z.strictObject({
  name: z.string().min(1).max(200),
  value: z.string().max(2_000),
});
/** An audience message or alert, e.g. "Parent of {child}, please come to the nursery". */
const MessageState = z.strictObject({
  visible: z.boolean(),
  /** The message as written, with `{field}` where each field goes. */
  text: z.string().max(4_000),
  /** The fields a panel can fill in, with the values last shown or saved. */
  fields: z.array(MessageField).max(50),
});
const MessageActions = {
  /** Show the message. Fields not given keep their current values. */
  show: z.strictObject({
    fields: z.record(z.string().min(1).max(200), z.string().max(2_000)).optional(),
  }),
  hide: NoParams,
};

// --- run: something that runs steps, such as an automation or a script --------------------------

export const RunStates = ['idle', 'running', 'done', 'failed', 'cancelled'] as const;
/** `todo`: a manual step that is open: someone has to do it and tick it off. */
export const RunStepStatuses = ['waiting', 'doing', 'todo', 'done', 'failed', 'skipped'] as const;
/**
 * A routine's progress. While it isn't running, `state` says how the last run ended (`idle`
 * before the first run) and `steps` keep that run's outcome, so a panel can show what happened.
 */
const RunState = z.strictObject({
  state: z.enum(RunStates),
  /** Why the last run failed or was stopped. */
  message: z.string().max(1_000).optional(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  /** What started the last run, e.g. "VIP 1 changed to true". */
  reason: z.string().max(1_000).optional(),
  /** A trigger since then that didn't start one, and why. */
  skipped: z
    .strictObject({ at: z.number(), trigger: z.string().max(1_000), why: z.string().max(1_000) })
    .optional(),
  /** The top-level steps of the current (or last) run, for a progress screen. */
  steps: z

    .array(
      z.strictObject({
        title: z.string().max(200),
        status: z.enum(RunStepStatuses),
        /** Why it failed. */
        message: z.string().max(1_000).optional(),
        /** A person does this one and ticks it off. */
        manual: z.boolean().optional(),
        /** The run doesn't wait for it. */
        optional: z.boolean().optional(),
        /** Manual, but ticks itself off when the server sees that it is done. */
        auto: z.boolean().optional(),
        /** Its guide: a help topic, with `#tab` to open at one of its tabs. */
        help: z.string().max(200).optional(),
        /** The steps it waits for, when that isn't simply the ones before it. */
        after: z.array(z.number().int().min(0)).max(200).optional(),
        /** Who ticked it off; absent when the server did. */
        by: z.string().max(200).optional(),
        /**
         * A wait in it timed out and the steps before it were resent: the latest retry, e.g.
         * `{ attempt: 1, of: 2 }` ("retry 1 of 2"). It stays once the step has ended.
         */
        retry: z
          .strictObject({ attempt: z.number().int().min(1), of: z.number().int().min(1) })
          .optional(),
        /** Each retry, oldest first, and why it was needed. */
        attempts: z
          .array(z.strictObject({ at: z.number(), message: z.string().max(1_000) }))
          .max(50)
          .optional(),
      }),
    )
    .max(200),
});
const RunActions = {
  start: NoParams,
  stop: NoParams,
  /** Tick off a manual step. `startedAt` names the run, so a late tap can't tick a newer one. */
  confirm: z.strictObject({ step: z.number().int().min(0).max(199), startedAt: z.number() }),
};

// --- checklist: a list people tick off, kept on the server ------------------------------------

const ChecklistItemId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/)
  .max(100);
/** The list as its file writes it: sections of items, for panels to draw. */
const ChecklistMeta = z.strictObject({
  sections: z
    .array(
      z.strictObject({
        title: z.string().max(200).optional(),
        items: z
          .array(
            z.strictObject({
              id: ChecklistItemId,
              title: z.string().max(200),
              /** Its guide: a help topic, with `#tab` to open at one of its tabs. */
              help: z.string().max(200).optional(),
              /** Not needed for the list to be complete. */
              optional: z.boolean().optional(),
              /** Ticks itself off when the server sees that it is done. */
              auto: z.boolean().optional(),
            }),
          )
          .max(200),
      }),
    )
    .max(50),
});
/** Which items are ticked, and by whom. `done` and `total` count the items that aren't optional. */
const ChecklistState = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: ChecklistItemId,
        done: z.boolean(),
        /** When it was ticked. */
        at: z.number().optional(),
        /** The panel or person who ticked it; absent when the server did. */
        by: z.string().max(200).optional(),
        /** The server ticked it, because its `until` held. */
        automatic: z.boolean().optional(),
      }),
    )
    .max(1_000),
  done: z.number().int().min(0),
  total: z.number().int().min(0),
  /** Every item that isn't optional is ticked. */
  complete: z.boolean(),
});
const ChecklistActions = {
  check: z.strictObject({ item: ChecklistItemId }),
  /** Unlike a manual step's, a checklist's tick can be taken back. */
  uncheck: z.strictObject({ item: ChecklistItemId }),
  /** Clear every tick. */
  reset: NoParams,
};

// --- video: a live picture from a camera or capture card ----------------------------------------

/** `h264`: fragmented MP4 for the browser's Media Source, with JPEG stills too; `jpeg`: stills only. */
export const VideoModes = ['h264', 'jpeg'] as const;
/**
 * `idle`: nobody is watching, so nothing is encoded. `starting`: ffmpeg is starting. `live`:
 * pictures are arriving. `stale`: they stopped arriving a few seconds ago. `error`: ffmpeg failed;
 * `reason` says why and the server tries again while someone watches.
 */
export const VideoStates = ['idle', 'starting', 'live', 'stale', 'error'] as const;
const VideoMeta = z.strictObject({
  mode: z.enum(VideoModes),
  /** The picture panels receive. */
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  /** Panels that may watch at once; more are told the limit is reached. */
  maxViewers: z.number().int().min(1).optional(),
  /** What it shows, e.g. the capture card's name. */
  source: z.string().max(200).optional(),
});
/**
 * Written by the server's stream relay, not the driver: only the server knows who is watching.
 * Panels receive the pictures from the stream endpoint (see docs/protocol.md), never through state.
 */
const VideoState = z.strictObject({
  state: z.enum(VideoStates),
  viewers: z.number().int().nonnegative(),
  reason: z.string().max(1_000).optional(),
  /** When `state` last changed. */
  since: z.number().optional(),
});

// --- protocol capabilities: send and receive raw protocol messages -----------------------------
//
// Generic drivers (MIDI, Art-Net, RossTalk, HTTP) have no fixed entities to offer: what they
// send is written in automations and on dashboard buttons, as in Home Assistant's services.
// Their actions take the message in `params`. Incoming messages are *events*: they have no
// state, are never stored, and reach automations through triggers (`trigger: midi`). Each
// event capability also declares the filter its trigger takes; drivers only pass on events that
// some armed trigger's filter matches (see events.ts).

/** One value or a non-empty list of them, in a trigger filter. */
const many = <T extends z.ZodType>(inner: T) => z.union([inner, z.array(inner).min(1)]);

const Byte = z.number().int().min(0).max(255);
const Data7 = z.number().int().min(0).max(127);
/** MIDI channels as people number them, 1–16. */
const MidiChannel = z.number().int().min(1).max(16);

/** Filters on the event's `value`, which fire only when it *enters* the range. */
const RangeFilter = {
  above: z.number().optional(),
  below: z.number().optional(),
};

// --- midi ---

export const MidiEventTypes = [
  'noteOn',
  'noteOff',
  'controlChange',
  'programChange',
  'pitchBend',
  'channelPressure',
  'polyPressure',
  'sysex',
  'start',
  'continue',
  'stop',
] as const;
const MidiActions = {
  /** Velocity defaults to 127. */
  noteOn: z.strictObject({ channel: MidiChannel, note: Data7, velocity: Data7.optional() }),
  /** Velocity defaults to 0. */
  noteOff: z.strictObject({ channel: MidiChannel, note: Data7, velocity: Data7.optional() }),
  controlChange: z.strictObject({ channel: MidiChannel, controller: Data7, value: Data7 }),
  /** Program 0–127, as sent on the wire (many devices display it as 1–128). */
  programChange: z.strictObject({ channel: MidiChannel, program: Data7 }),
  /** -8192 (down) to 8191 (up); 0 is centre. */
  pitchBend: z.strictObject({
    channel: MidiChannel,
    value: z.number().int().min(-8192).max(8191),
  }),
  /** Raw bytes: a SysEx message (F0 … F7) or any other complete MIDI message. */
  send: z.strictObject({ bytes: z.array(Byte).min(1).max(1024) }),
};
/**
 * One incoming message. `value` is its main number, so `above`/`below` work for any type: the
 * velocity of a note, a controller's value, the program, the pitch bend or the pressure.
 * `previous` is the last value of the same controller (or pitch bend, or pressure) on the
 * same channel, when there was one.
 */
const MidiEvent = z.strictObject({
  type: z.enum(MidiEventTypes),
  channel: MidiChannel.optional(),
  note: Data7.optional(),
  velocity: Data7.optional(),
  controller: Data7.optional(),
  program: Data7.optional(),
  value: z.number().optional(),
  previous: z.number().optional(),
  bytes: z.array(Byte).max(1024).optional(),
});
const MidiFilter = {
  type: many(z.enum(MidiEventTypes)).optional(),
  channel: many(MidiChannel).optional(),
  note: many(Data7).optional(),
  controller: many(Data7).optional(),
  program: many(Data7).optional(),
  value: many(z.number()).optional(),
  ...RangeFilter,
};

// --- dmx: Art-Net (and later sACN) ---

/** Art-Net's 15-bit port address: net × 256 + subnet × 16 + universe. */
const Universe = z.number().int().min(0).max(32767);
const DmxChannel = z.number().int().min(1).max(512);
const DmxActions = {
  /**
   * Set one channel (`value`) or consecutive channels from `channel` (`values`), optionally
   * fading over `fade` seconds. `universe` defaults to the device's.
   */
  set: z
    .strictObject({
      universe: Universe.optional(),
      channel: DmxChannel,
      value: Byte.optional(),
      values: z.array(Byte).min(1).max(512).optional(),
      fade: z.number().min(0).max(3600).optional(),
    })
    .refine((p) => (p.value === undefined) !== (p.values === undefined), {
      message: 'give value or values',
    })
    .refine((p) => p.channel - 1 + (p.values?.length ?? 1) <= 512, {
      message: 'the values run past channel 512',
    }),
  /** Set every channel of a universe to 0. */
  blackout: z.strictObject({
    universe: Universe.optional(),
    fade: z.number().min(0).max(3600).optional(),
  }),
};
/** A watched channel changed. Sent only for channels a trigger watches, and only on change. */
const DmxEvent = z.strictObject({
  universe: Universe,
  channel: DmxChannel,
  value: Byte,
  previous: Byte.optional(),
});
const DmxFilter = {
  universe: many(Universe).optional(),
  /** Required: a trigger on every channel of a universe would fire on every fade. */
  channel: many(DmxChannel),
  value: many(Byte).optional(),
  ...RangeFilter,
};

// --- rosstalk ---

const RossTalkLine = z
  .string()
  .min(1)
  .max(1000)
  .regex(/^[^\r\n]*$/, 'one command, without line breaks');
const RossTalkActions = {
  /** One RossTalk command, e.g. `GPI 5`, `CC 2:7`, `MEM 3:1`. */
  send: z.strictObject({ command: RossTalkLine }),
};
/** A command received: `GPI 5` is command `GPI`, args `5`. Commands are upper-cased. */
const RossTalkEvent = z.strictObject({
  command: z.string().min(1).max(100),
  args: z.string().max(1000),
  text: z.string().max(1000),
});
const RossTalkFilter = {
  command: many(z.string().min(1)).optional(),
  args: many(z.union([z.string(), z.number()])).optional(),
  text: many(z.string().min(1)).optional(),
};

// --- remote: keys on a remote control ---------------------------------------------------------

/**
 * Shared key names. Each driver maps them to its device's own codes, so `remote.press home`
 * works on any brand of TV, and lists the keys it accepts in metadata. A driver may add keys
 * only its device has (Roku's `find-remote`), named the same way: lowercase and hyphenated.
 */
export const RemoteKeys = [
  'power',
  'power-on',
  'power-off',
  'home',
  'back',
  'exit',
  'menu',
  'guide',
  'info',
  'search',
  'up',
  'down',
  'left',
  'right',
  'select',
  'enter',
  'backspace',
  'play-pause',
  'play',
  'pause',
  'stop',
  'rewind',
  'fast-forward',
  'replay',
  'volume-up',
  'volume-down',
  'mute',
  'channel-up',
  'channel-down',
  'input',
] as const;
const RemoteKeyName = z
  .string()
  .max(40)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'a key name such as home or volume-up');
const RemoteMeta = z.strictObject({
  /** The keys this device accepts; panels and editors offer these. */
  keys: z.array(RemoteKeyName).optional(),
});
const RemoteActions = {
  /** Press and release a key, `repeat` times (e.g. volume-up five steps). */
  press: z.strictObject({ key: RemoteKeyName, repeat: z.number().int().min(1).max(20).optional() }),
};

// --- companion: Bitfocus Companion's buttons, by location ---

/** Where a button is, as Companion shows it: pages from 1, rows and columns from 0. */
const CompanionLocation = {
  page: z.number().int().min(1),
  row: z.number().int().min(0),
  column: z.number().int().min(0),
};
const RotateDirection = z.enum(['left', 'right']);
const CompanionActions = {
  /** Press and release. */
  press: z.strictObject(CompanionLocation),
  /** Press and keep down until `up`. */
  down: z.strictObject(CompanionLocation),
  up: z.strictObject(CompanionLocation),
  rotate: z.strictObject({ ...CompanionLocation, direction: RotateDirection }),
  /** Make this the button's current step, counted from 1. */
  setStep: z.strictObject({ ...CompanionLocation, step: z.number().int().min(1) }),
};

// --- button: a button that lives on another system, with the look it has there ---

/** `image` is the whole button as drawn, text included; without it, draw text on background. */
const ButtonState = z.strictObject({
  text: z.string().max(1_000),
  color: HexColor,
  background: HexColor,
  pressed: z.boolean(),
  image: AssetPath.optional(),
});
const ButtonActions = {
  /** Press and release. */
  press: NoParams,
  /**
   * Press and keep down. Send it again every second while held: the driver releases a button
   * that isn't held again within a few seconds, so a panel that dies can't leave one down.
   */
  hold: NoParams,
  release: NoParams,
  rotate: z.strictObject({ direction: RotateDirection }),
};

// --- http ---

export const HttpMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const;
const HttpScalar = z.union([z.string(), z.number(), z.boolean()]);
const HttpActions = {
  /**
   * A request to the device. `path` is relative to the device's base URL and may not name
   * another host. An object or array `body` is sent as JSON.
   */
  request: z.strictObject({
    method: z.enum(HttpMethods).optional(),
    path: z
      .string()
      .max(2000)
      .regex(/^\/(?!\/)[^\s]*$/, 'a path on the device, starting with /')
      .optional(),
    query: z.record(z.string(), HttpScalar).optional(),
    headers: z.record(z.string().min(1), z.string()).optional(),
    body: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]).optional(),
  }),
};

// --- module: anything a hosted Companion module can do, by the names the module gives it ---

const ModuleActions = {
  /** `options` left out get the module's defaults. The driver checks both against the module. */
  run: z.strictObject({
    action: z.string().min(1).max(500),
    options: z.record(z.string(), z.unknown()).optional(),
  }),
};

// --- catalog ----------------------------------------------------------------------------------

type ActionSchemas = Record<string, z.ZodType>;

interface EventDefinition {
  /** An event as the driver reports it. */
  schema: z.ZodType;
  /** The fields a trigger may filter on, as a Zod object shape. */
  filter: z.ZodRawShape;
}

interface CapabilityDefinition {
  kind: 'state' | 'momentary' | 'telemetry';
  meta: z.ZodType;
  state: z.ZodType | null;
  actions: ActionSchemas;
  /** Present when the capability reports incoming messages as events. */
  event?: EventDefinition;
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
  sequence: {
    kind: 'state',
    meta: SequenceMeta,
    state: SequenceState,
    actions: SequenceActions,
  },
  browse: { kind: 'momentary', meta: NoMeta, state: null, actions: BrowseActions },
  message: { kind: 'state', meta: NoMeta, state: MessageState, actions: MessageActions },
  run: { kind: 'state', meta: NoMeta, state: RunState, actions: RunActions },
  checklist: {
    kind: 'state',
    meta: ChecklistMeta,
    state: ChecklistState,
    actions: ChecklistActions,
  },
  midi: {
    kind: 'momentary',
    meta: NoMeta,
    state: null,
    actions: MidiActions,
    event: { schema: MidiEvent, filter: MidiFilter },
  },
  dmx: {
    kind: 'momentary',
    meta: NoMeta,
    state: null,
    actions: DmxActions,
    event: { schema: DmxEvent, filter: DmxFilter },
  },
  rosstalk: {
    kind: 'momentary',
    meta: NoMeta,
    state: null,
    actions: RossTalkActions,
    event: { schema: RossTalkEvent, filter: RossTalkFilter },
  },
  http: { kind: 'momentary', meta: NoMeta, state: null, actions: HttpActions },
  companion: { kind: 'momentary', meta: NoMeta, state: null, actions: CompanionActions },
  module: { kind: 'momentary', meta: NoMeta, state: null, actions: ModuleActions },
  button: { kind: 'state', meta: NoMeta, state: ButtonState, actions: ButtonActions },
  remote: { kind: 'momentary', meta: RemoteMeta, state: null, actions: RemoteActions },
  video: { kind: 'state', meta: VideoMeta, state: VideoState, actions: {} },
} as const satisfies Record<string, CapabilityDefinition>;

/** The trigger filter shape of each event capability, for the automation schema. */
export const EVENT_FILTERS = {
  midi: MidiFilter,
  dmx: DmxFilter,
  rosstalk: RossTalkFilter,
} as const;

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

/** Capabilities that report incoming messages as events (MIDI, DMX, RossTalk). */
export type EventCapabilityType = {
  [C in CapabilityType]: Catalog[C] extends { event: EventDefinition } ? C : never;
}[CapabilityType];
export const EVENT_CAPABILITY_TYPES = Object.keys(EVENT_FILTERS) as EventCapabilityType[];

export type CapabilityEvent<C extends EventCapabilityType> = Catalog[C] extends {
  event: { schema: infer S extends z.ZodType };
}
  ? z.infer<S>
  : never;
export type MidiEvent = CapabilityEvent<'midi'>;
export type DmxEvent = CapabilityEvent<'dmx'>;
export type RossTalkEvent = CapabilityEvent<'rosstalk'>;

export type CapabilityMeta<C extends CapabilityType> = z.infer<Catalog[C]['meta']>;
export type CapabilityState<C extends StatefulCapabilityType> =
  Catalog[C]['state'] extends z.ZodType ? z.infer<Catalog[C]['state']> : never;
export type CapabilityActionName<C extends CapabilityType> = keyof Catalog[C]['actions'] & string;
export type CapabilityActionParams<
  C extends CapabilityType,
  A extends CapabilityActionName<C>,
> = Catalog[C]['actions'][A] extends z.ZodType ? z.infer<Catalog[C]['actions'][A]> : never;

export type PowerStateValue = (typeof PowerStates)[number];
export type RemoteKey = (typeof RemoteKeys)[number];
export type ClockKind = (typeof ClockKinds)[number];
export type RepeatMode = (typeof RepeatModes)[number];
export type TransportState = CapabilityState<'transport'>;
export type NowPlayingState = CapabilityState<'now-playing'>;
export type ClockState = CapabilityState<'clock'>;
export type SequenceState = CapabilityState<'sequence'>;
export type SequenceItem = z.infer<typeof SequenceItem>;
export type MessageState = CapabilityState<'message'>;
export type ButtonState = CapabilityState<'button'>;
export type RunState = CapabilityState<'run'>;
export type RunStateValue = (typeof RunStates)[number];
export type RunStepStatus = (typeof RunStepStatuses)[number];
export type ChecklistMeta = CapabilityMeta<'checklist'>;
export type ChecklistState = CapabilityState<'checklist'>;
export type VideoMeta = CapabilityMeta<'video'>;
export type VideoState = CapabilityState<'video'>;
export type VideoMode = (typeof VideoModes)[number];
export type VideoStateValue = (typeof VideoStates)[number];

export function isCapabilityType(value: string): value is CapabilityType {
  return Object.hasOwn(CAPABILITIES, value);
}

export function isStatefulCapability(type: CapabilityType): type is StatefulCapabilityType {
  return CAPABILITIES[type].state !== null;
}

export function isTelemetryCapability(type: CapabilityType): type is TelemetryCapabilityType {
  return CAPABILITIES[type].kind === 'telemetry';
}

export function isEventCapability(type: string): type is EventCapabilityType {
  return Object.hasOwn(EVENT_FILTERS, type);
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

export function validateCapabilityEvent(
  type: CapabilityType,
  event: unknown,
): ValidationResult<unknown> {
  const definition: CapabilityDefinition = CAPABILITIES[type];
  if (!definition.event) return { ok: false, error: `Capability "${type}" has no events` };
  return check(definition.event.schema, event);
}

/** Check a trigger filter (the trigger's fields other than `trigger`, `entity`, `enabled`). */
export function validateEventFilter(
  type: EventCapabilityType,
  filter: unknown,
): ValidationResult<Record<string, unknown>> {
  return check(z.strictObject(EVENT_FILTERS[type]), filter);
}

export function validateMeterFrame(values: unknown): ValidationResult<number[]> {
  return check(MeterFrame, values);
}
