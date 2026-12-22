/**
 * Driver configuration fields.
 *
 * These are a subset of Bitfocus Companion's `SomeCompanionConfigField`
 * (@companion-module/base 2.x), with the same type names and properties, so the admin form
 * can later render a Companion module's fields unchanged. As in Companion, `secret-text`
 * values are kept apart from the rest of the config: they are stored separately, passed to
 * the driver separately and left out of exports unless the admin opts in.
 */
import { z } from 'zod';
import type { ValidationResult } from './capabilities.ts';
import { parseFeedbacks } from './module-feedbacks.ts';

interface FieldBase {
  id: string;
  label: string;
  tooltip?: string;
  description?: string;
  /** Column span in a 12-column form grid. Defaults to 12. */
  width?: number;
  /** Kept with the settings but not shown in the form: something the driver saves for itself. */
  hidden?: boolean;
}

export interface TextInputField extends FieldBase {
  type: 'textinput';
  default?: string;
  /** Set to 1 to make the field required. */
  minLength?: number;
  /** A regular expression the value must match, written as in Companion: "/^\\d+$/". */
  regex?: string;
  /** The text means something, and gets a form of its own: see module-feedbacks.ts. */
  editor?: 'module-feedbacks';
}

export interface SecretTextField extends FieldBase {
  type: 'secret-text';
  default?: string;
  minLength?: number;
}

export interface NumberField extends FieldBase {
  type: 'number';
  default: number;
  min: number;
  max: number;
  step?: number;
}

export interface CheckboxField extends FieldBase {
  type: 'checkbox';
  default: boolean;
}

export interface DropdownField extends FieldBase {
  type: 'dropdown';
  choices: { id: string | number; label: string }[];
  default: string | number;
}

export interface StaticTextField extends FieldBase {
  type: 'static-text';
  value: string;
}

export type ConfigField =
  TextInputField | SecretTextField | NumberField | CheckboxField | DropdownField | StaticTextField;

const fieldBase = {
  // Settings are kept in plain objects by field id.
  id: z
    .string()
    .min(1)
    .refine((id) => id !== '__proto__', 'is not a usable id'),
  label: z.string(),
  tooltip: z.string().optional(),
  description: z.string().optional(),
  width: z.number().optional(),
  hidden: z.boolean().optional(),
};

const RegexSource = z.string().refine((source) => {
  try {
    parseRegex(source);
    return true;
  } catch {
    return false;
  }
}, 'is not a valid regular expression');

const ConfigFieldsShape = z
  .array(
    z.discriminatedUnion('type', [
      z.object({
        ...fieldBase,
        type: z.literal('textinput'),
        default: z.string().optional(),
        minLength: z.number().optional(),
        regex: RegexSource.optional(),
        editor: z.literal('module-feedbacks').optional(),
      }),
      z.object({
        ...fieldBase,
        type: z.literal('secret-text'),
        default: z.string().optional(),
        minLength: z.number().optional(),
      }),
      z.object({
        ...fieldBase,
        type: z.literal('number'),
        default: z.number(),
        min: z.number(),
        max: z.number(),
        step: z.number().optional(),
      }),
      z.object({ ...fieldBase, type: z.literal('checkbox'), default: z.boolean() }),
      z.object({
        ...fieldBase,
        type: z.literal('dropdown'),
        choices: z.array(z.object({ id: z.union([z.string(), z.number()]), label: z.string() })),
        default: z.union([z.string(), z.number()]),
      }),
      z.object({ ...fieldBase, type: z.literal('static-text'), value: z.string() }),
    ]),
  )
  .refine((fields) => new Set(fields.map((f) => f.id)).size === fields.length, {
    message: 'two fields have the same id',
  });

/** Validate a settings form a driver sent (`getConfigFields`). Unknown properties are dropped. */
export function validateConfigFields(input: unknown): ValidationResult<ConfigField[]> {
  const result = ConfigFieldsShape.safeParse(input);
  return result.success
    ? { ok: true, value: result.data as ConfigField[] }
    : { ok: false, error: z.prettifyError(result.error) };
}

export type ConfigValue = string | number | boolean;
export type DeviceConfig = Record<string, ConfigValue>;
export type DeviceSecrets = Record<string, string>;

export interface ConfigWithSecrets {
  config: DeviceConfig;
  secrets: DeviceSecrets;
}

const MAX_SAVED_LENGTH = 1_000_000;
const SavedConfig = z
  .object({
    config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    secrets: z.record(z.string(), z.string()),
  })
  .refine((saved) => JSON.stringify(saved).length <= MAX_SAVED_LENGTH, 'is too much to keep');

/** Check settings a driver saves (`DriverContext.saveConfig`): the kind of values, not the form. */
export function validateSavedConfig(input: unknown): ValidationResult<ConfigWithSecrets> {
  const result = SavedConfig.safeParse(input);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, error: z.prettifyError(result.error) };
}

export type ConfigValidation =
  { ok: true; value: ConfigWithSecrets } | { ok: false; errors: Record<string, string> };

/** The defaults of every field, for a new device. */
export function defaultConfig(fields: ConfigField[]): ConfigWithSecrets {
  const config: DeviceConfig = {};
  const secrets: DeviceSecrets = {};
  for (const field of fields) {
    if (field.type === 'static-text' || field.default === undefined) continue;
    if (field.type === 'secret-text') secrets[field.id] = field.default;
    else config[field.id] = field.default;
  }
  return { config, secrets };
}

/** Parse a Companion-style "/pattern/flags" string, or a bare pattern. */
function parseRegex(source: string): RegExp {
  const match = /^\/(.*)\/([a-z]*)$/.exec(source);
  return match ? new RegExp(match[1]!, match[2]) : new RegExp(source);
}

function feedbacksProblem(text: string): string | undefined {
  try {
    parseFeedbacks(text);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

function asRecord(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
}

/**
 * Check a config and its secrets against the fields. Missing values fall back to defaults;
 * unknown keys are dropped.
 */
export function validateConfig(
  fields: ConfigField[],
  configInput: unknown,
  secretsInput: unknown = {},
): ConfigValidation {
  const configSource = asRecord(configInput);
  const secretsSource = asRecord(secretsInput);
  const config: DeviceConfig = {};
  const secrets: DeviceSecrets = {};
  const errors: Record<string, string> = {};

  for (const field of fields) {
    if (field.type === 'static-text') continue;
    const source = field.type === 'secret-text' ? secretsSource : configSource;
    const raw = Object.hasOwn(source, field.id) ? source[field.id] : field.default;

    switch (field.type) {
      case 'textinput':
      case 'secret-text': {
        const text = raw ?? '';
        if (typeof text !== 'string') {
          errors[field.id] = 'must be text';
        } else if (field.minLength !== undefined && text.length < field.minLength) {
          errors[field.id] =
            field.minLength === 1 ? 'is required' : `needs at least ${field.minLength} characters`;
        } else if (
          field.type === 'textinput' &&
          field.regex &&
          text !== '' &&
          !parseRegex(field.regex).test(text)
        ) {
          errors[field.id] = 'is not in the expected format';
        } else if (field.type === 'textinput' && field.editor && feedbacksProblem(text)) {
          errors[field.id] = `can't be used: ${feedbacksProblem(text)}`;
        } else if (field.type === 'secret-text') {
          secrets[field.id] = text;
        } else {
          config[field.id] = text;
        }
        break;
      }
      case 'number': {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          errors[field.id] = 'must be a number';
        } else if (raw < field.min || raw > field.max) {
          errors[field.id] = `must be between ${field.min} and ${field.max}`;
        } else {
          config[field.id] = raw;
        }
        break;
      }
      case 'checkbox': {
        if (typeof raw !== 'boolean') errors[field.id] = 'must be true or false';
        else config[field.id] = raw;
        break;
      }
      case 'dropdown': {
        const choice = field.choices.find((c) => c.id === raw);
        if (!choice) errors[field.id] = 'is not one of the choices';
        else config[field.id] = choice.id;
        break;
      }
    }
  }

  return Object.keys(errors).length > 0
    ? { ok: false, errors }
    : { ok: true, value: { config, secrets } };
}
