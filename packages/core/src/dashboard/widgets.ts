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
      variant: z.enum(['solid', 'soft', 'outline']).optional(),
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
      pack: slot(['sensor'], 'The pack’s own mute switch: live or muted', false),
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
    },
  },
  status: {
    description: 'A read-only value: device status, a sensor, a power state.',
    slots: {
      target: slot(['status', 'sensor', 'power', 'switch', 'transport'], 'The value to show'),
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
      'A music player: track and artist, progress, transport buttons and a playlist list.',
    slots: {
      track: slot(['now-playing'], 'Title, artist and artwork'),
      transport: slot(['transport'], 'Play, pause, next, previous'),
      clock: slot(['clock'], 'Playhead, for the progress bar'),
      playlist: slot(['source-select'], 'Playlists to pick from'),
    },
    size: [4, 6],
    props: {
      /** List the playlists under the controls. */
      playlists: z.boolean().optional(),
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
    },
  },
  preset: {
    description:
      'A large button that starts the room: runs its steps in order, showing their progress, ' +
      'then opens a page.',
    slots: {},
    size: [4, 1],
    props: {
      /** Run in order; each waits for its commands (or `until`) before the next. */
      steps: z.array(Step).optional(),
      /** The page to open when the steps are done, or straight away without steps. */
      page: z.string().optional(),
      /** Under the title while starting, e.g. "This takes about a minute." */
      note: z.string().optional(),
      /** The button that leaves the progress screen for `page` (default "Open dashboard"). */
      open_label: z.string().optional(),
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
