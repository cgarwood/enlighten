/**
 * Enlighten's own variables: values an admin defines under Admin › Variables and the server
 * stores, like Home Assistant's `input_*` helpers or Companion's custom variables. Each is the
 * entity `variable.<id>` on the built-in Enlighten device, with an existing capability, so the
 * widgets for those work unchanged:
 *
 * | Type       | Capability      | Value (`state('variable.x')`)                              |
 * | ---------- | --------------- | ---------------------------------------------------------- |
 * | `boolean`  | `switch`        | `true` / `false`                                           |
 * | `number`   | `number`        | a number between `min` and `max`                           |
 * | `text`     | `text`          | a string                                                   |
 * | `choice`   | `source-select` | the chosen option, as written (`'Youth'`)                  |
 * | `datetime` | `datetime`      | `YYYY-MM-DD`, `HH:MM` or `YYYY-MM-DDTHH:MM`, or `null`      |
 *
 * Dates and times always have that one shape (local time, no seconds, no offset), so they
 * compare correctly as text: `state('variable.next_service') >= '2027-01-03'`.
 */
import { z } from 'zod';
import type { EntityCapabilities } from './entity.ts';

export const VARIABLE_TYPES = ['boolean', 'number', 'text', 'choice', 'datetime'] as const;
export type VariableType = (typeof VARIABLE_TYPES)[number];

/** What each type is called on screen. */
export const VARIABLE_TYPE_NAMES: Record<VariableType, string> = {
  boolean: 'On/off',
  number: 'Number',
  text: 'Text',
  choice: 'Choice list',
  datetime: 'Date and time',
};

/**
 * Who may change a variable from a panel or their account. Automations and scripts always may.
 * `technicians`: anyone signed in (technicians and admins). `panels`: the panels listed (by
 * name, former name or id) and signed-in admins.
 */
export const VARIABLE_CHANGE_RULES = ['anyone', 'technicians', 'admins', 'panels'] as const;
export type VariableChangeRule = (typeof VARIABLE_CHANGE_RULES)[number];

/** Lower case letters, digits and `_`, starting with a letter: `walk_in_music`. */
export const VARIABLE_ID_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
export const MAX_VARIABLE_NAME = 200;
export const MAX_VARIABLE_TEXT = 4_000;
export const MAX_VARIABLE_OPTIONS = 100;

/** A variable's entity key on the Enlighten device, which is also how config refers to it. */
export const variableKey = (id: string) => `variable.${id}`;

export type VariableValue = boolean | number | string | null;
const ValueSchema = z.union([z.boolean(), z.number(), z.string().max(MAX_VARIABLE_TEXT), z.null()]);

const base = {
  id: z.string().regex(VARIABLE_ID_PATTERN, 'use lower case letters, digits and _'),
  name: z.string().trim().min(1, 'give it a name').max(MAX_VARIABLE_NAME),
  notes: z.string().max(2_000).optional(),
  change: z.enum(VARIABLE_CHANGE_RULES).default('anyone'),
  /** For `change: panels`: panel names or ids. */
  panels: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  /** The value it starts with, and goes back to when a change to its settings rules it out. */
  initial: ValueSchema.optional(),
};

const finite = z.number().finite();

/** A variable's definition, as the admin page sends it and the config export holds it. */
export const VariableDefinitionSchema = z
  .discriminatedUnion('type', [
    z.strictObject({ ...base, type: z.literal('boolean') }),
    z.strictObject({
      ...base,
      type: z.literal('number'),
      min: finite,
      max: finite,
      step: finite.positive().optional(),
      unit: z.string().max(20).optional(),
      /** How panels show it by default: a slider, or − and + buttons. */
      mode: z.enum(['slider', 'stepper']).optional(),
    }),
    z.strictObject({
      ...base,
      type: z.literal('text'),
      maxLength: z.number().int().min(1).max(MAX_VARIABLE_TEXT).optional(),
      /** A regular expression the whole value must match. */
      pattern: z.string().max(500).optional(),
    }),
    z.strictObject({
      ...base,
      type: z.literal('choice'),
      options: z.array(z.string().trim().min(1).max(100)).min(1).max(MAX_VARIABLE_OPTIONS),
    }),
    z.strictObject({
      ...base,
      type: z.literal('datetime'),
      hasDate: z.boolean(),
      hasTime: z.boolean(),
    }),
  ])
  .superRefine((def, ctx) => {
    if (def.type === 'number' && def.min >= def.max) {
      ctx.addIssue({ code: 'custom', path: ['max'], message: 'must be more than the minimum' });
    }
    if (def.type === 'text' && def.pattern !== undefined) {
      try {
        new RegExp(def.pattern, 'u');
      } catch {
        ctx.addIssue({ code: 'custom', path: ['pattern'], message: 'is not a valid pattern' });
      }
    }
    if (def.type === 'choice' && new Set(def.options).size !== def.options.length) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'has the same option twice' });
    }
    if (def.type === 'datetime' && !def.hasDate && !def.hasTime) {
      ctx.addIssue({ code: 'custom', path: ['hasTime'], message: 'needs a date, a time or both' });
    }
    if (def.change === 'panels' && !def.panels?.length) {
      ctx.addIssue({ code: 'custom', path: ['panels'], message: 'name at least one panel' });
    }
    if (def.initial !== undefined && def.initial !== null) {
      const checked = checkVariableValue(def as VariableDefinition, def.initial);
      if (!checked.ok) {
        ctx.addIssue({ code: 'custom', path: ['initial'], message: checked.error });
      }
    }
  });
export type VariableDefinition = z.output<typeof VariableDefinitionSchema>;
export type VariableDefinitionInput = z.input<typeof VariableDefinitionSchema>;

/** A variable as the admin API lists it: its definition, current value and who set it. */
export type VariableInfo = VariableDefinition & {
  entityId: string;
  value: VariableValue;
  /** Epoch ms of the last change of value, if it has changed since it was made. */
  changedAt?: number;
  /** The panel, person or automation that made it. */
  changedBy?: string;
  /** Ids it had before, which config can still use. */
  formerIds: string[];
};

// --- values ---------------------------------------------------------------------------------

export type ValueCheck = { ok: true; value: VariableValue } | { ok: false; error: string };

const pad = (n: number) => String(n).padStart(2, '0');
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?$/;

function validDate(text: string): boolean {
  const m = DATE.exec(text);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d;
}

function shortTime(text: string): string | undefined {
  const m = TIME.exec(text);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return undefined;
  return `${m[1]}:${m[2]}`;
}

/**
 * A date, time or both in the one shape variables keep: `YYYY-MM-DD`, `HH:MM`,
 * `YYYY-MM-DDTHH:MM`, local time. A date and time with an offset (`Z`, `-05:00`) is turned into
 * local time; seconds are dropped. Returns undefined for anything else.
 */
export function normalizeDateTime(
  text: string,
  shape: { hasDate: boolean; hasTime: boolean },
): string | undefined {
  const value = text.trim();
  let date: string | undefined;
  let time: string | undefined;
  const both = DATE_TIME.exec(value);
  if (both) {
    if (both[3]) {
      const parsed = new Date(value.replace(' ', 'T'));
      if (Number.isNaN(parsed.getTime())) return undefined;
      date = localDate(parsed);
      time = localTime(parsed);
    } else {
      if (!validDate(both[1]!)) return undefined;
      date = both[1];
      time = shortTime(both[2]!);
      if (time === undefined) return undefined;
    }
  } else if (validDate(value)) {
    date = value;
  } else {
    time = shortTime(value);
    if (time === undefined) return undefined;
  }
  if (shape.hasDate && shape.hasTime) {
    // A date alone means its start; a time alone has no date to go with.
    if (date === undefined) return undefined;
    return `${date}T${time ?? '00:00'}`;
  }
  if (shape.hasDate) return date;
  return time;
}

/** Whether a value can be this variable's, and the value as it is kept. */
export function checkVariableValue(def: VariableDefinition, value: unknown): ValueCheck {
  const fail = (error: string): ValueCheck => ({ ok: false, error });
  switch (def.type) {
    case 'boolean':
      return typeof value === 'boolean' ? { ok: true, value } : fail('must be on or off');
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail('must be a number');
      if (value < def.min || value > def.max) {
        return fail(`must be between ${def.min} and ${def.max}`);
      }
      return { ok: true, value: snap(def, value) };
    }
    case 'text': {
      if (typeof value !== 'string') return fail('must be text');
      if (def.maxLength !== undefined && value.length > def.maxLength) {
        return fail(`has at most ${def.maxLength} characters`);
      }
      if (value.length > MAX_VARIABLE_TEXT) return fail(`is too long`);
      if (def.pattern !== undefined && !matchesPattern(def.pattern, value)) {
        return fail(`doesn’t match the pattern ${def.pattern}`);
      }
      return { ok: true, value };
    }
    case 'choice':
      return typeof value === 'string' && def.options.includes(value)
        ? { ok: true, value }
        : fail(`must be one of ${def.options.join(', ')}`);
    case 'datetime': {
      if (value === null) return { ok: true, value: null };
      const shape =
        def.hasDate && def.hasTime ? 'a date and time' : def.hasDate ? 'a date' : 'a time';
      if (typeof value !== 'string') return fail(`must be ${shape}`);
      const normal = normalizeDateTime(value, def);
      return normal === undefined ? fail(`must be ${shape}`) : { ok: true, value: normal };
    }
  }
}

function matchesPattern(pattern: string, value: string): boolean {
  try {
    return new RegExp(`^(?:${pattern})$`, 'u').test(value);
  } catch {
    return true;
  }
}

/** Round to the step, counted from `min`, without float noise. */
function snap(def: { min: number; max: number; step?: number | undefined }, value: number) {
  if (!def.step) return value;
  const steps = Math.round((value - def.min) / def.step);
  const decimals = Math.max(decimalsOf(def.step), decimalsOf(def.min));
  const snapped = Number((def.min + steps * def.step).toFixed(decimals));
  return Math.min(def.max, Math.max(def.min, snapped));
}

const decimalsOf = (n: number) => (String(n).split('.')[1] ?? '').length;

/** The value a new variable starts with: its `initial`, else off, the minimum, '', the first option. */
export function initialValue(def: VariableDefinition): VariableValue {
  if (def.initial !== undefined) {
    const checked = checkVariableValue(def, def.initial);
    if (checked.ok) return checked.value;
  }
  switch (def.type) {
    case 'boolean':
      return false;
    case 'number':
      return snap(def, Math.min(def.max, Math.max(def.min, 0)));
    case 'text':
      return '';
    case 'choice':
      return def.options[0]!;
    case 'datetime':
      return null;
  }
}

/**
 * The value to keep after the definition changed: the same where it still fits, a number
 * clamped into the new range, text cut to the new length, a date or time converted to the new
 * shape where it can be; otherwise the initial value.
 */
export function repairVariableValue(def: VariableDefinition, value: unknown): VariableValue {
  const checked = checkVariableValue(def, value);
  if (checked.ok) return checked.value;
  if (def.type === 'number' && typeof value === 'number' && Number.isFinite(value)) {
    return snap(def, Math.min(def.max, Math.max(def.min, value)));
  }
  if (def.type === 'text' && typeof value === 'string' && def.maxLength !== undefined) {
    const cut = checkVariableValue(def, value.slice(0, def.maxLength));
    if (cut.ok) return cut.value;
  }
  if (def.type === 'datetime' && typeof value === 'string') {
    // From a date and time to a date or a time: keep the part that is still wanted.
    const [date, time] = value.split('T');
    const part = def.hasDate ? date : time;
    const converted = part === undefined ? undefined : normalizeDateTime(part, def);
    if (converted !== undefined) return converted;
  }
  return initialValue(def);
}

// --- entities -------------------------------------------------------------------------------

/** The capability a variable of this type has. */
export function variableCapability(
  type: VariableType,
): 'switch' | 'number' | 'text' | 'source-select' | 'datetime' {
  switch (type) {
    case 'boolean':
      return 'switch';
    case 'number':
      return 'number';
    case 'text':
      return 'text';
    case 'choice':
      return 'source-select';
    case 'datetime':
      return 'datetime';
  }
}

/** The capabilities (with metadata) of a variable's entity. */
export function variableCapabilities(def: VariableDefinition): EntityCapabilities {
  switch (def.type) {
    case 'boolean':
      return { switch: {} };
    case 'number':
      return {
        number: {
          min: def.min,
          max: def.max,
          ...(def.step !== undefined ? { step: def.step } : {}),
          ...(def.unit ? { unit: def.unit } : {}),
          ...(def.mode ? { mode: def.mode } : {}),
        },
      };
    case 'text':
      return {
        text: {
          ...(def.maxLength !== undefined ? { maxLength: def.maxLength } : {}),
          ...(def.pattern !== undefined ? { pattern: def.pattern } : {}),
        },
      };
    case 'choice':
      return { 'source-select': {} };
    case 'datetime':
      return { datetime: { hasDate: def.hasDate, hasTime: def.hasTime } };
  }
}

/** The capability state for a value. */
export function variableState(def: VariableDefinition, value: VariableValue): unknown {
  switch (def.type) {
    case 'boolean':
      return { on: value === true };
    case 'number':
      return { value: typeof value === 'number' ? value : def.min };
    case 'text':
      return { value: typeof value === 'string' ? value : '' };
    case 'choice':
      return {
        selected: typeof value === 'string' ? value : null,
        options: def.options.map((option) => ({ id: option, label: option })),
      };
    case 'datetime':
      return { value: typeof value === 'string' ? value : null };
  }
}

/** The new value a command to a variable's entity asks for. */
export function commandValue(
  def: VariableDefinition,
  current: VariableValue,
  capability: string,
  action: string,
  params: Record<string, unknown>,
): ValueCheck {
  const expected = variableCapability(def.type);
  if (capability !== expected) {
    return { ok: false, error: `has no ${capability} (it is ${VARIABLE_TYPE_NAMES[def.type]})` };
  }
  if (capability === 'switch') {
    return checkVariableValue(def, action === 'toggle' ? current !== true : params.on);
  }
  if (capability === 'source-select') return checkVariableValue(def, params.option);
  return checkVariableValue(def, params.value);
}

/** A value for people: on/off, a number with its unit, the text. */
export function showVariableValue(def: VariableDefinition, value: VariableValue): string {
  if (value === null) return '—';
  if (def.type === 'boolean') return value ? 'On' : 'Off';
  if (def.type === 'number') return `${value}${def.unit ? ` ${def.unit}` : ''}`;
  return String(value);
}
