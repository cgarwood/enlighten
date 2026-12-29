/**
 * The built-in widget types: the keys each accepts beyond the common ones, its slots, and its
 * default size. Shared by the server (to check config) and the panels (to render it).
 *
 * A **slot** is a named entity binding. Slots marked `fromEntity` use the widget's `entity`
 * unless `bind` names another; the rest are only filled by `bind`. A channel strip takes its
 * level, mute and meter from one dLive input, and its battery and RF readings from the
 * wireless receiver's entities.
 */
import { z } from 'zod';
import type { CapabilityType } from '../capabilities.ts';
import {
  Defaults,
  DynamicBoolean,
  DynamicString,
  perBreakpoint,
  Step,
  widgetBase,
} from './schema.ts';

export interface SlotSpec {
  /** Capabilities the slot can use, in order of preference. */
  capabilities: CapabilityType[];
  fromEntity: boolean;
  description: string;
}

export interface WidgetSpec {
  description: string;
  slots: Record<string, SlotSpec>;
  size: [number, number];
  props: z.ZodRawShape;
  /** Holds child widgets under `widgets`. */
  container?: boolean;
}

const slot = (
  capabilities: CapabilityType[],
  description: string,
  fromEntity = true,
): SlotSpec => ({
  capabilities,
  fromEntity,
  description,
});

const FaderProps = {
  orientation: z.enum(['vertical', 'horizontal']).optional(),
  /** Lowest and highest position a panel may set, 0–1. Admin-set fader floor and ceiling. */
  min: z.number().min(0).max(1).optional(),
  max: z.number().min(0).max(1).optional(),
  /**
   * `relative` (the default): the fader moves as far as the finger does, from where it was, and
   * a tap changes nothing. `jump`: it goes to where it is touched.
   */
  touch: z.enum(['relative', 'jump']).optional(),
  /** Draw a dB scale using this desk's fader law. */
  scale: z.enum(['dlive', 'none']).optional(),
  meter: z.boolean().optional(),
  /** Show the dB (or %) readout. */
  readout: z.boolean().optional(),
};

export const WIDGETS = {
  group: {
    description: 'A card holding other widgets on its own grid, with an optional title.',
    slots: {},
    size: [4, 4],
    container: true,
    props: {
      columns: perBreakpoint(z.number().int().min(1).max(48)).optional(),
      rows: perBreakpoint(z.union([z.number().int().min(1).max(48), z.literal('auto')])).optional(),
      gap: z.number().min(0).optional(),
      /** Draw the card. `false` makes the group a pure layout box. */
      card: z.boolean().optional(),
      /** Show one widget at a time, with a tab for each named by its title. */
      tabs: z.boolean().optional(),
      /** Defaults for the widgets inside, on top of the page's. */
      defaults: Defaults.optional(),
      widgets: z.array(z.record(z.string(), z.unknown())),
    },
  },
  label: {
    description: 'Text: a heading, an instruction or a live value.',
    slots: { target: slot([], 'Any entity, for expressions') },
    size: [4, 1],
    props: {
      text: DynamicString.optional(),
      size: z.enum(['sm', 'md', 'lg', 'xl']).optional(),
      align: z.enum(['start', 'center', 'end']).optional(),
    },
  },
  button: {
    description:
      'A touch button. Tapping fires a trigger, toggles a switch, power or mute, or selects ' +
      '`option` on a source-select, unless `tap` says otherwise. Lit while `active` is true.',
    slots: {
      target: slot(['trigger', 'switch', 'power', 'mute', 'source-select'], 'What tapping acts on'),
    },
    size: [2, 1],
    props: {
      /** For a source-select entity: the option this button selects. */
      option: z.string().optional(),
      /** Lit state. Defaults to the target being on / muted / selected. */
      active: DynamicBoolean.optional(),
      /** `stripe`: left-aligned with a bar in its colour down the left edge, e.g. a macro. */
      variant: z.enum(['solid', 'soft', 'outline', 'stripe']).optional(),
      /** Smaller: 40 px high with smaller text, for a row of minor actions. */
      compact: z.boolean().optional(),
    },
  },
  toggle: {
    description: 'An on/off control for a mute, power or switch, showing live state.',
    slots: { target: slot(['mute', 'power', 'switch'], 'The state to toggle') },
    size: [2, 1],
    props: {
      on_label: DynamicString.optional(),
      off_label: DynamicString.optional(),
      on_icon: DynamicString.optional(),
      off_icon: DynamicString.optional(),
    },
  },
  fader: {
    description: 'A touch fader for a level, with an optional meter beside it.',
    slots: {
      level: slot(['level'], 'The level to control'),
      meter: slot(['meter'], 'The meter to draw beside it'),
    },
    size: [2, 6],
    props: FaderProps,
  },
  'channel-strip': {
    description:
      'A mixer channel: name, wireless battery and RF, fader with meter and scale, dB readout ' +
      'and mute.',
    slots: {
      level: slot(['level'], 'Fader'),
      mute: slot(['mute'], 'Mute button'),
      meter: slot(['meter'], 'Meter'),
      battery: slot(['sensor'], 'Wireless pack battery, %', false),
      rf: slot(['sensor'], 'Wireless RF signal, 0–4 bars', false),
      pack: slot(
        ['sensor'],
        'The pack’s own mute switch: live or muted; on if it doesn’t say, off without a pack',
        false,
      ),
    },
    size: [2, 8],
    props: {
      ...FaderProps,
      /** Battery % at or below which the wireless row turns red. */
      low_battery: z.number().min(0).max(100).optional(),
    },
  },
  'source-picker': {
    description: 'Buttons for each option of a source-select, with the selected one lit.',
    slots: { select: slot(['source-select'], 'The source-select to drive') },
    size: [4, 2],
    props: {
      /**
       * Which options to show, in order, and how. Without it every option the device reports
       * is shown with its own label.
       */
      options: z
        .array(
          z.union([
            z.string(),
            z.strictObject({
              id: z.string(),
              label: DynamicString.optional(),
              icon: DynamicString.optional(),
              visibility: DynamicBoolean.optional(),
            }),
          ]),
        )
        .optional(),
      columns: z.number().int().min(1).max(12).optional(),
      /** How the selected option is lit: `live` (red, program), `cue` (green) or the accent. */
      tone: z.enum(['live', 'cue', 'accent']).optional(),
      /** Smaller buttons (44 px), for a picker in a side pane. */
      compact: z.boolean().optional(),
    },
  },
  status: {
    description: 'A read-only value: device status, a sensor, a power state.',
    slots: {
      target: slot(
        [
          'status',
          'sensor',
          'power',
          'switch',
          'transport',
          'number',
          'text',
          'source-select',
          'datetime',
        ],
        'The value to show',
      ),
    },
    size: [3, 1],
    props: {
      /** The text; defaults to the entity's value. */
      text: DynamicString.optional(),
      /** `ok`, `warning` or `error`; defaults to the status capability's severity. */
      severity: DynamicString.optional(),
    },
  },
  'now-playing': {
    description:
      'A music player: artwork, track and artist, progress, transport buttons and a playlist ' +
      'list. `layout: bar` lays it out in a row, with seek, shuffle, repeat, volume and where ' +
      'it plays, to go under a music library.',
    slots: {
      track: slot(['now-playing'], 'Title, artist and artwork'),
      transport: slot(['transport'], 'Play, pause, next, previous; seek, shuffle and repeat'),
      clock: slot(['clock'], 'Playhead, for the progress bar'),
      playlist: slot(['source-select'], 'Playlists to pick from'),
      volume: slot(['level'], 'The player’s volume'),
      output: slot(['source-select'], 'Where it plays, e.g. a Spotify `spotify-output`', false),
    },
    size: [4, 6],
    props: {
      /** `card` (default): stacked, with the playlists. `bar`: one row, for under a library. */
      layout: z.enum(['card', 'bar']).optional(),
      /** List the playlists under the controls (card layout). */
      playlists: z.boolean().optional(),
      /** Show the volume fader (default: in the bar layout, when there is a volume). */
      volume: z.boolean().optional(),
      /** A line after where it plays, e.g. "Music channel on the desk". */
      note: DynamicString.optional(),
    },
  },
  'music-library': {
    description:
      'Music to pick from, as on a music app: sources side by side, search, playlists, and the ' +
      'tracks of the one open, the playing one lit. Tapping a track plays it. Works with any ' +
      '`browse` entity that lists music: Spotify, a ProPresenter `audio-library`.',
    slots: { browse: slot(['browse'], 'The music source, e.g. Spotify’s `spotify`') },
    size: [8, 6],
    props: {
      /** Several sources, a tab each, instead of the widget’s `entity`. */
      sources: z
        .array(z.strictObject({ entity: z.string(), title: z.string().optional() }))
        .max(8)
        .optional(),
      /** The search box, for sources that can search (default true). */
      search: z.boolean().optional(),
    },
  },
  light: {
    description:
      'A light: a glowing bulb, its level in words, an on/off switch and buttons for set levels.',
    slots: {
      level: slot(['level'], 'Brightness'),
      power: slot(['power', 'switch'], 'On/off; without it the switch sets the level to 0 or full'),
    },
    size: [4, 2],
    props: {
      /** A small heading above the light, as on a group. */
      label: DynamicString.optional(),
      /** Level buttons in %, or `false` for none. Default: Off, 25%, 50%, 75%, Full. */
      levels: z
        .union([
          z.literal(false),
          z.array(
            z.union([
              z.number().min(0).max(100),
              z.strictObject({ value: z.number().min(0).max(100), label: z.string() }),
            ]),
          ),
        ])
        .optional(),
      /** A slider for any level, above the level buttons. Like a fader, it never asks `confirm`. */
      slider: z.boolean().optional(),
      /** How the slider follows a finger, as on a fader: `relative` (default) or `jump`. */
      touch: z.enum(['relative', 'jump']).optional(),
    },
  },
  preset: {
    description:
      'A large button that starts the room: starts a script on the server (`entity`) or runs ' +
      'its own steps in order, showing their progress, then opens a page.',
    slots: {
      run: slot(['run'], 'A script or automation to start and follow, e.g. `script.room_on`'),
    },
    size: [4, 1],
    props: {
      /**
       * Run in order in the panel; each waits for its commands (or `until`) before the next.
       * A script (`entity`) is better: it keeps going if the panel sleeps or reloads.
       */
      steps: z.array(Step).optional(),
      /** The page to open when the steps are done, or straight away without steps. */
      page: z.string().optional(),
      /** Under the title while starting, e.g. "This takes about a minute." */
      note: z.string().optional(),
      /** The button that leaves the progress screen for `page` (default "Open dashboard"). */
      open_label: z.string().optional(),
    },
  },
  'slide-grid': {
    description:
      'The slides on screen as a grid of pictures, in sections with their colours, the live ' +
      'one lit. Tapping a slide shows it. Works with any sequence that has items.',
    slots: { sequence: slot(['sequence'], 'The slides, e.g. a ProPresenter `slides`') },
    size: [8, 6],
    props: {
      columns: perBreakpoint(z.number().int().min(1).max(12)).optional(),
      /**
       * `image` (default): the picture, its group named in the bar. `text`: the slide's text
       * instead of the picture. `both`: the picture, the slide's label in the bar.
       */
      show: z.enum(['image', 'text', 'both']).optional(),
      /** Previous and next buttons above the grid. */
      controls: z.boolean().optional(),
      /** Section headings between groups; otherwise each slide's bar names its group. */
      sections: z.boolean().optional(),
      /** Keep the live slide in view (default true). */
      follow: z.boolean().optional(),
    },
  },
  'now-next': {
    description:
      'The slide on screen beside the one that comes next. With a playlist bound, the last ' +
      'slide shows which item follows. Works with any sequence that has items.',
    slots: {
      sequence: slot(['sequence'], 'The slides, e.g. a ProPresenter `slides`'),
      playlist: slot(['sequence'], 'What the slides belong to, e.g. a `playlist`', false),
    },
    size: [6, 4],
    props: {
      /** `image` (default): the slide's picture. `text`: its words, larger. */
      show: z.enum(['image', 'text']).optional(),
      /** Previous and next buttons below. */
      controls: z.boolean().optional(),
    },
  },
  'cue-list': {
    description:
      'A sequence as a list, with its headings: playlist items, announcements, cues. The live ' +
      'one is lit; tapping one goes to it.',
    slots: { sequence: slot(['sequence'], 'The list, e.g. a ProPresenter `playlist`') },
    size: [4, 6],
    props: {
      /** Previous and next buttons above the list. */
      controls: z.boolean().optional(),
      /** Number the items. */
      numbers: z.boolean().optional(),
      /** A search box that filters the list. */
      search: z.boolean().optional(),
      /** Keep the live item in view (default true). */
      follow: z.boolean().optional(),
    },
  },
  browser: {
    description:
      'A library, playlists or media bin, a level at a time: tap a folder to open it, tap an ' +
      'item to fire it. Items that are both (a presentation) open on tap and fire from ▶.',
    slots: { browse: slot(['browse'], 'What to browse, e.g. a ProPresenter `library`') },
    size: [6, 6],
    props: {
      /** Open here and never go above it: a path the device gave, e.g. one playlist. */
      root: z.string().max(1_000).optional(),
      /** Columns when items have pictures; lists otherwise. */
      columns: perBreakpoint(z.number().int().min(1).max(12)).optional(),
      /** A search box that filters the level shown. */
      search: z.boolean().optional(),
    },
  },
  message: {
    description:
      'An audience message: its fields to fill in, then Show; Hide takes it down. Lit while ' +
      'it is showing.',
    slots: { message: slot(['message'], 'The message') },
    size: [4, 3],
    props: {
      /** Ready-made values to pick from, by field name, e.g. `{ Child: [A12, B4] }`. */
      suggestions: z.record(z.string(), z.array(z.string())).optional(),
    },
  },
  checklist: {
    description:
      'A checklist from checklists/: its sections and items to tick off, who ticked each and ' +
      'when, how many are done, and Reset. Every panel shows the same ticks.',
    slots: {
      checklist: slot(['checklist'], 'The checklist, e.g. `checklist.between_services`'),
    },
    size: [4, 6],
    props: {
      /** Show Reset, which asks first and clears every tick (default true). */
      reset: z.boolean().optional(),
    },
  },
  'text-entry': {
    description:
      'Type text and show it, e.g. a stage message; ready-made texts fill the box in one tap, ' +
      'and Clear takes it down.',
    slots: { text: slot(['text'], 'The text to set') },
    size: [4, 2],
    props: {
      placeholder: z.string().optional(),
      /** Ready-made texts: a tap puts one in the box. */
      presets: z.array(z.string()).optional(),
      /** Show Clear, which sends an empty text (default true). */
      clear: z.boolean().optional(),
    },
  },
  number: {
    description:
      'A number to set, e.g. a variable: − and + buttons with the value between, or a slider. ' +
      'Shows the unit; never goes past the minimum or maximum.',
    slots: { number: slot(['number'], 'The number to set, e.g. `variable.attendance`') },
    size: [3, 2],
    props: {
      /** `stepper`: − value +; `slider`: drag. Default: what the entity says, else stepper. */
      mode: z.enum(['stepper', 'slider']).optional(),
      /** How much − and + change it. Default: the entity's step, else 1. */
      step: z.number().positive().optional(),
    },
  },
  datetime: {
    description:
      'A date, a time of day or both to set, e.g. a variable, with the device’s own picker.',
    slots: {
      datetime: slot(['datetime'], 'The date or time to set, e.g. `variable.next_service`'),
    },
    size: [3, 2],
    props: {},
  },
  'live-button': {
    description:
      'A button from another system, drawn as it looks there, with its live colours and text: ' +
      'a Companion button. Tapping presses it.',
    slots: { button: slot(['button'], 'The button, e.g. a Companion `button-1-0-2`') },
    size: [2, 2],
    props: {
      /**
       * Press on touch and release on letting go, for buttons that act while held. Otherwise a
       * tap presses and releases. Can't be combined with `confirm`.
       */
      hold: z.boolean().optional(),
    },
  },
  video: {
    description:
      'A live picture from a camera or capture card, a second or so behind, marked Delayed. ' +
      'Says when pictures stop arriving or too many panels are watching; a tap fills the screen.',
    slots: { video: slot(['video'], 'The picture, e.g. a video capture device’s `video`') },
    size: [6, 4],
    props: {
      /** `contain` (default): the whole picture, with bars. `cover`: fill the box, cropping. */
      fit: z.enum(['contain', 'cover']).optional(),
      /** `auto` (default): H.264 where the panel plays it, else JPEG stills. */
      format: z.enum(['auto', 'h264', 'jpeg']).optional(),
      /** Seconds without a new picture before it is marked stale (default 3). */
      stale_after: z.number().min(1).max(60).optional(),
      /** Show the Delayed tag (default true). */
      delayed: z.boolean().optional(),
      /** A tap fills the screen with the picture (default true). */
      fullscreen: z.boolean().optional(),
    },
  },
  clock: {
    description: 'A countdown, count-up, playhead or time of day, with optional controls.',
    slots: { clock: slot(['clock'], 'The clock to show') },
    size: [3, 2],
    props: {
      format: z.enum(['auto', 'mm:ss', 'h:mm:ss']).optional(),
      /** Start / stop / reset buttons, when the clock is controllable. */
      controls: z.boolean().optional(),
      /** One row (name, time, small buttons) for a list of timers inside a group. */
      compact: z.boolean().optional(),
      /** A bar that fills as the time goes, for clocks with a known length. */
      progress: z.boolean().optional(),
      /** Turn the time amber when this many seconds or fewer are left. */
      warn_at: z.number().positive().optional(),
    },
  },
} satisfies Record<string, WidgetSpec>;

export type WidgetType = keyof typeof WIDGETS;
export const WIDGET_TYPES = Object.keys(WIDGETS) as WidgetType[];

export function isWidgetType(type: string): type is WidgetType {
  return Object.hasOwn(WIDGETS, type);
}

const schemas = new Map<string, z.ZodType>();

/** The strict schema for one widget type: the common keys plus the type's own. */
export function widgetSchema(type: WidgetType): z.ZodType {
  let schema = schemas.get(type);
  if (!schema) {
    const spec: WidgetSpec = WIDGETS[type];
    schema = z.strictObject({ ...widgetBase, ...spec.props, type: z.literal(type) });
    schemas.set(type, schema);
  }
  return schema;
}

/** The entity reference a slot uses for a widget, if any. */
export function slotRef(
  widget: { type: string; entity?: string | undefined; bind?: Record<string, string> | undefined },
  slotName: string,
): string | undefined {
  const bound = widget.bind?.[slotName];
  if (bound !== undefined) return bound;
  if (!isWidgetType(widget.type)) return undefined;
  const spec: WidgetSpec = WIDGETS[widget.type];
  return spec.slots[slotName]?.fromEntity ? widget.entity : undefined;
}
