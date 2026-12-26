/**
 * Between a module's input fields and ours: its settings form becomes an Enlighten one, saved
 * settings become what the module expects, and the options of an action or feedback, as someone
 * wrote them in YAML, are checked and completed.
 */
import {
  validateConfig,
  type ConfigField,
  type ConfigWithSecrets,
  type DeviceConfig,
  type DeviceSecrets,
} from '@enlighten/core';

/** An input field as modules send it. Nothing but `id` and `type` can be counted on. */
export interface RawField {
  id: string;
  type: string;
  label?: string;
  tooltip?: string;
  description?: string;
  width?: number;
  default?: unknown;
  value?: unknown;
  choices?: { id: string | number; label: string }[];
  allowCustom?: boolean;
  min?: number;
  max?: number;
  step?: number;
  regex?: string;
  required?: boolean;
  minLength?: number;
  returnType?: string;
  isVisibleExpression?: string;
  isVisibleFn?: string;
  /** Of a `bonjour-device`: an address unless it says otherwise. */
  valueFormat?: string;
}

/** Our own settings, next to the module's. */
export const VARIABLES_FIELD = 'enlighten-variables';
export const FEEDBACKS_FIELD = 'enlighten-feedbacks';
/**
 * What a module saved that its settings form doesn't have, as JSON: often a token from pairing. It
 * is a secret because nobody can tell what is in it.
 */
export const KEPT_FIELD = 'enlighten-kept';
const OWN_FIELDS: ConfigField[] = [
  {
    type: 'textinput',
    id: VARIABLES_FIELD,
    label: 'Variables to show',
    description:
      'Names, separated by commas; * stands for anything (output_*). Each becomes a sensor.',
    default: '*',
  },
  {
    type: 'textinput',
    id: FEEDBACKS_FIELD,
    label: 'Feedbacks to watch',
    editor: 'module-feedbacks',
    description:
      'As name = feedback option=value, separated by semicolons. Each becomes a sensor. Example: led-live = input_bg input=2 output=1',
  },
  { type: 'secret-text', id: KEPT_FIELD, label: 'Saved by the module', hidden: true },
];

const isSecret = (field: RawField) =>
  field.type === 'secret-text' ||
  // Before API 1.13 there was no field type for these.
  (field.type === 'textinput' &&
    /passw|passphrase|secret|token|api.?key/i.test(`${field.id} ${field.label ?? ''}`));

const plainText = (value: unknown) =>
  String(value ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .trim();

const number = (value: unknown, fallback: number) => {
  const n = value === '' || value === null ? NaN : Number(value);
  return Number.isFinite(n) ? n : fallback;
};

function compile(source: string | undefined): RegExp | undefined {
  const match = source && /^\/(.*)\/([a-z]*)$/s.exec(source);
  if (!match) return undefined;
  try {
    return new RegExp(match[1]!, match[2]);
  } catch {
    return undefined;
  }
}

/** The choice someone means, whether they wrote `1` or `"1"`. */
const choiceOf = (field: RawField, value: unknown) =>
  field.choices?.find((c) => String(c.id) === String(value));

/** One field of the settings form, or none if we can't show it; the module's default then holds. */
function translate(field: RawField): ConfigField | undefined {
  const base = {
    id: field.id,
    label: field.label || field.id,
    ...(field.tooltip ? { tooltip: plainText(field.tooltip) } : {}),
    ...(field.description ? { description: plainText(field.description) } : {}),
    ...(typeof field.width === 'number' ? { width: field.width } : {}),
  };
  // We show fields that Companion would hide until they matter, so those can't be required.
  const conditional = Boolean(field.isVisibleExpression || field.isVisibleFn);
  const required = !conditional && (field.required || (field.minLength ?? 0) > 0);
  const text = {
    ...(field.default === undefined || field.default === null
      ? {}
      : { default: String(field.default) }),
    ...(required ? { minLength: Math.max(1, field.minLength ?? 1) } : {}),
  };

  if (isSecret(field)) return { ...base, ...text, type: 'secret-text' };
  switch (field.type) {
    case 'static-text':
      return { ...base, type: 'static-text', value: plainText(field.value) };
    case 'textinput':
      return {
        ...base,
        ...text,
        type: 'textinput',
        ...(compile(field.regex) ? { regex: field.regex! } : {}),
      };
    case 'bonjour-device':
      if (field.valueFormat && field.valueFormat !== 'address') return undefined;
      return {
        ...base,
        type: 'textinput',
        default: '',
        description: [
          base.description,
          'Filled in when the device was found on the network, as address:port. Can be left empty if there is another setting for the address.',
        ]
          .filter(Boolean)
          .join(' '),
      };
    case 'number': {
      const min = number(field.min, Number.MIN_SAFE_INTEGER);
      const max = number(field.max, Number.MAX_SAFE_INTEGER);
      return {
        ...base,
        type: 'number',
        min,
        max,
        default: Math.min(max, Math.max(min, number(field.default, 0))),
        ...(typeof field.step === 'number' ? { step: field.step } : {}),
      };
    }
    case 'checkbox':
      return { ...base, type: 'checkbox', default: field.default === true };
    case 'dropdown': {
      const choices = (field.choices ?? []).map(({ id, label }) => ({ id, label: String(label) }));
      if (field.allowCustom || choices.length === 0) return { ...base, ...text, type: 'textinput' };
      return {
        ...base,
        type: 'dropdown',
        choices,
        default: (choiceOf(field, field.default) ?? choices[0]!).id,
      };
    }
    case 'multidropdown':
      return {
        ...base,
        type: 'textinput',
        default: Array.isArray(field.default) ? field.default.join(', ') : '',
        description: `Any of these, separated by commas: ${describeChoices(field)}`,
      };
    default:
      return undefined;
  }
}

/** The settings form for a module: its own fields, then ours. */
export function settingsForm(fields: RawField[]): ConfigField[] {
  const form: ConfigField[] = [];
  const used = new Set(OWN_FIELDS.map((f) => f.id));
  for (const field of fields) {
    let ours = translate(field);
    if (!ours) continue;
    if (used.has(ours.id)) {
      // Real modules repeat the ids of their headings.
      if (ours.type !== 'static-text') continue;
      ours = { ...ours, id: `${ours.id}#${form.length}` };
    }
    used.add(ours.id);
    form.push(ours);
  }
  return [...form, ...OWN_FIELDS];
}

/** A module's own settings: whatever it likes, by name. */
interface ModuleSettings {
  config: Record<string, unknown>;
  secrets: Record<string, unknown>;
}

function keptSettings(secrets: DeviceSecrets): ModuleSettings {
  try {
    const { config, secrets: more } = JSON.parse(secrets[KEPT_FIELD] || '{}') as ModuleSettings;
    return { config: { ...config }, secrets: { ...more } };
  } catch {
    return { config: {}, secrets: {} };
  }
}

/** Saved settings, as the module expects them. */
export function moduleSettings(
  fields: RawField[],
  config: DeviceConfig,
  secrets: DeviceSecrets,
): ModuleSettings {
  const result = keptSettings(secrets);
  const done = new Set<string>();
  for (const field of fields) {
    if (field.type === 'static-text') continue;
    const target = field.type === 'secret-text' ? result.secrets : result.config;
    const name = `${field.type === 'secret-text'} ${field.id}`;
    if (done.has(name)) continue;
    done.add(name);
    const shown = translate(field) !== undefined;
    if (!shown && Object.hasOwn(target, field.id)) continue;
    const saved = isSecret(field) ? secrets[field.id] : config[field.id];
    if (saved === undefined || !shown) {
      if (field.default !== undefined) target[field.id] = field.default;
    } else if (field.type === 'multidropdown') {
      target[field.id] = splitList(String(saved)).map((v) => choiceOf(field, v)?.id ?? v);
    } else if (field.type === 'dropdown') {
      target[field.id] = choiceOf(field, saved)?.id ?? saved;
    } else if (field.type === 'bonjour-device') {
      // As Companion says that none is chosen.
      target[field.id] = saved || null;
    } else {
      target[field.id] = saved;
    }
  }
  return result;
}

/**
 * What to change in the saved settings (`known`) after the module saved its own: what the form has,
 * if it differs, and the rest under `KEPT_FIELD`. `refused` names what the form wouldn't take.
 */
export function changedSettings(
  fields: RawField[],
  given: { config?: unknown; secrets?: unknown },
  known: ConfigWithSecrets,
): ConfigWithSecrets & { refused: string[] } {
  const changes = { config: {}, secrets: {}, refused: [] } as ConfigWithSecrets & {
    refused: string[];
  };
  const kept = keptSettings(known.secrets);
  for (const part of ['config', 'secrets'] as const) {
    const settings = given[part];
    if (typeof settings !== 'object' || settings === null) continue;
    const rest: [string, unknown][] = [];
    for (const [id, value] of Object.entries(settings)) {
      const field = fields.find(
        (f) =>
          f.id === id &&
          f.type !== 'static-text' &&
          (f.type === 'secret-text') === (part === 'secrets'),
      );
      const shown = field && translate(field);
      if (!field || !shown) {
        rest.push([id, value]);
        continue;
      }
      const ours = isSecret(field) ? 'secrets' : 'config';
      const saved = { [id]: asSaved(field, value) };
      const checked = validateConfig([shown], saved, saved);
      if (!checked.ok) changes.refused.push(id);
      else if (checked.value[ours][id] !== known[ours][id]) {
        Object.assign(changes[ours], checked.value[ours]);
      }
    }
    kept[part] = Object.fromEntries(rest);
  }
  const text = JSON.stringify(kept);
  if (text !== JSON.stringify(keptSettings(known.secrets))) changes.secrets[KEPT_FIELD] = text;
  return changes;
}

/** The other way around from `moduleSettings`; whether it is acceptable is checked after. */
function asSaved(field: RawField, value: unknown): unknown {
  switch (field.type) {
    case 'number':
      return number(value, NaN);
    case 'checkbox':
      return Boolean(value);
    case 'multidropdown':
      return Array.isArray(value) ? value.join(', ') : value;
    case 'dropdown':
      if (choiceOf(field, value) && !field.allowCustom) return choiceOf(field, value)!.id;
      break;
  }
  return typeof value === 'object' && value !== null ? value : String(value ?? '');
}

const splitList = (text: string) =>
  text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

/** "1 (Camera 1), 2 (Camera 2)", as far as it fits. */
export function describeChoices(field: RawField, limit = 30): string {
  const choices = field.choices ?? [];
  const shown = choices
    .slice(0, limit)
    .map(({ id, label }) => (String(id) === String(label) ? String(id) : `${id} (${label})`));
  return shown.join(', ') + (choices.length > limit ? `, and ${choices.length - limit} more` : '');
}

/**
 * The options for an action or feedback: those given, checked and turned into the right type, and
 * the module's defaults for the rest. Throws an error that says what is wrong and what would do.
 */
export function resolveOptions(
  fields: RawField[],
  given: Record<string, unknown>,
): Record<string, unknown> {
  const inputs = fields.filter((f) => f.type !== 'static-text');
  for (const name of Object.keys(given)) {
    if (inputs.some((f) => f.id === name)) continue;
    const known = inputs.map((f) => f.id).join(', ');
    throw new Error(`There is no option “${name}”. ${known ? `Options: ${known}` : 'It has none'}`);
  }
  const options: Record<string, unknown> = {};
  for (const field of inputs) {
    const value = Object.hasOwn(given, field.id) ? resolve(field, given[field.id]) : field.default;
    if (value !== undefined) options[field.id] = value;
  }
  return options;
}

function resolve(field: RawField, value: unknown): unknown {
  const wrong = (hint: string) => new Error(`Option “${field.id}” must be ${hint}`);
  switch (field.type) {
    case 'textinput':
    case 'secret-text': {
      if (typeof value === 'object') throw wrong('text');
      const text = String(value);
      const pattern = compile(field.regex);
      if (text !== '' && pattern && !pattern.test(text)) throw wrong(`like ${field.regex}`);
      return text;
    }
    case 'number': {
      const n = typeof value === 'number' || typeof value === 'string' ? number(value, NaN) : NaN;
      const { min = -Infinity, max = Infinity } = field;
      if (!(n >= min && n <= max)) throw wrong(`a number from ${min} to ${max}`);
      return n;
    }
    case 'checkbox':
      if (value === true || value === 'true') return true;
      if (value === false || value === 'false') return false;
      throw wrong('true or false');
    case 'dropdown': {
      const choice = choiceOf(field, value);
      if (choice) return choice.id;
      if (field.allowCustom && typeof value !== 'object') return value;
      throw wrong(`one of: ${describeChoices(field)}`);
    }
    case 'multidropdown': {
      const values = Array.isArray(value) ? value : splitList(String(value));
      return values.map((v) => {
        const choice = choiceOf(field, v);
        if (!choice) throw wrong(`any of: ${describeChoices(field)}`);
        return choice.id;
      });
    }
    case 'colorpicker': {
      // Everything in a watched feedback is text.
      if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
      const hex = typeof value === 'string' && /^#([0-9a-f]{6})$/i.exec(value);
      return hex && field.returnType !== 'string' ? parseInt(hex[1]!, 16) : value;
    }
    default:
      return value;
  }
}
