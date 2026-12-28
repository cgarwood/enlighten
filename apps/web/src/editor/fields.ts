/**
 * Turns the config schemas (Zod) into form fields for the property sheet, so every key a
 * widget, page or screen accepts gets an editor without a hand-written form for each.
 *
 * Keys whose value is too free-form for a field (style maps, defaults, nested conditions) get
 * a YAML box instead.
 */
import {
  Actions,
  DynamicBoolean,
  DynamicString,
  Duration,
  Tokens,
} from '@enlighten/core/dashboard';

export type FieldKind =
  | { kind: 'text'; multiline?: boolean; numeric?: boolean }
  | { kind: 'number'; min?: number | undefined; max?: number | undefined; integer?: boolean }
  | { kind: 'bool' }
  | { kind: 'enum'; options: string[] }
  | { kind: 'dynamic-text' }
  | { kind: 'dynamic-bool' }
  | { kind: 'actions' }
  | { kind: 'duration' }
  | { kind: 'tokens' }
  | { kind: 'list' }
  | { kind: 'per-breakpoint'; inner: FieldKind }
  /** A small object with its own fields; `off`: it may also be `false`. */
  | { kind: 'object'; shape: Record<string, Schema>; off?: boolean }
  | { kind: 'object-list'; shape: Record<string, Schema> }
  | { kind: 'yaml' };

/** A Zod schema, seen only through its definition (the web app doesn't depend on Zod). */
export type Schema = object;

interface Def {
  type: string;
  innerType?: Schema;
  options?: Schema[];
  entries?: Record<string, string>;
  values?: unknown[];
  element?: Schema;
  shape?: Record<string, Schema>;
  getter?: () => Schema;
  checks?: { _zod: { def: { check: string; value?: number; inclusive?: boolean } } }[];
  format?: string;
}

const defOf = (schema: Schema): Def => (schema as { _zod: { def: Def } })._zod.def;

/** Strip optional/nullable/default wrappers. */
export function unwrap(schema: Schema): Schema {
  let s = schema;
  for (;;) {
    const def = defOf(s);
    if (
      (def.type === 'optional' || def.type === 'nullable' || def.type === 'default') &&
      def.innerType
    ) {
      s = def.innerType;
    } else if (def.type === 'lazy' && def.getter) {
      s = def.getter();
    } else {
      return s;
    }
  }
}

/** The keys of an object schema. */
export function shapeOf(schema: Schema): Record<string, Schema> {
  return defOf(unwrap(schema)).shape ?? {};
}

const isPerBreakpoint = (def: Def): Schema | undefined => {
  if (def.type !== 'union' || def.options?.length !== 2) return undefined;
  const [inner, record] = def.options;
  const shape = defOf(record!).shape;
  return shape && Object.keys(shape).sort().join() === 'desktop,phone,tablet' ? inner : undefined;
};

export function fieldKind(schema: Schema): FieldKind {
  const s = unwrap(schema);
  if (s === DynamicString) return { kind: 'dynamic-text' };
  if (s === DynamicBoolean) return { kind: 'dynamic-bool' };
  if (s === Actions) return { kind: 'actions' };
  if (s === Duration) return { kind: 'duration' };
  if (s === Tokens) return { kind: 'tokens' };
  const def = defOf(s);
  switch (def.type) {
    case 'string':
      return { kind: 'text' };
    case 'number': {
      let min: number | undefined;
      let max: number | undefined;
      let integer = def.format === 'safeint' || def.format === 'int32';
      for (const check of def.checks ?? []) {
        const c = check._zod.def;
        if (c.check === 'greater_than') min = c.value;
        if (c.check === 'less_than') max = c.value;
        if (c.check === 'number_format') integer = true;
      }
      return { kind: 'number', min, max, integer };
    }
    case 'boolean':
      return { kind: 'bool' };
    case 'enum':
      return { kind: 'enum', options: Object.values(def.entries ?? {}) };
    case 'literal':
      return { kind: 'enum', options: (def.values ?? []).map(String) };
    case 'array': {
      const element = def.element ? defOf(unwrap(def.element)) : undefined;
      if (element?.type === 'string') return { kind: 'list' };
      if (element?.type === 'object' && element.shape)
        return { kind: 'object-list', shape: element.shape };
      return { kind: 'yaml' };
    }
    case 'object':
      return def.shape ? { kind: 'object', shape: def.shape } : { kind: 'yaml' };
    case 'union': {
      const inner = isPerBreakpoint(def);
      if (inner) return { kind: 'per-breakpoint', inner: fieldKind(inner) };
      // `tap: Action | Action[]`
      const options = def.options ?? [];
      if (options.some((o) => unwrap(o) === Actions)) return { kind: 'actions' };
      // `button: false | { … }`
      if (options.length === 2) {
        const [a, b] = options.map((o) => defOf(unwrap(o)));
        if (a?.type === 'literal' && a.values?.[0] === false && b?.type === 'object' && b.shape) {
          return { kind: 'object', shape: b.shape, off: true };
        }
      }
      // A choice of literals and strings: a text box with suggestions.
      const kinds = options.map((o) => defOf(unwrap(o)).type);
      if (kinds.every((k) => k === 'literal' || k === 'enum')) {
        return {
          kind: 'enum',
          options: options.flatMap((o) => {
            const d = defOf(unwrap(o));
            return d.type === 'literal'
              ? (d.values ?? []).map(String)
              : Object.values(d.entries ?? {});
          }),
        };
      }
      if (kinds.every((k) => k === 'string' || k === 'number' || k === 'literal')) {
        // `rows: 4 | auto`: a text box that keeps numbers numbers.
        return { kind: 'text', numeric: kinds.includes('number') };
      }
      if (kinds.includes('boolean') && kinds.includes('string') && kinds.length === 2) {
        // `confirm: true | "Question?"`
        return { kind: 'text' };
      }
      return { kind: 'yaml' };
    }
    default:
      return { kind: 'yaml' };
  }
}

/** "on_label" → "On label". */
export function humanize(key: string): string {
  const text = key.replace(/[_-]+/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** One-line help for common keys, shown under the field. */
export const HINTS: Record<string, string> = {
  entity: 'Fills the widget’s slots unless Bind names another entity.',
  visibility: 'Hide the widget unless this is true.',
  disabled: 'Grey the widget out and ignore taps while this is true.',
  lock: 'readonly: the control stops responding while the panel is locked. Not used yet.',
  confirm: 'Ask before acting: “true”, or the question to ask.',
  tap: 'What a tap does. Leave empty for the widget’s own behaviour.',
  color: 'Accent colour: a token like $c-audio, or #rrggbb.',
  notes: 'For whoever edits this dashboard. Panels never show notes.',
  rows: 'A number divides the height evenly; auto sizes rows by content and scrolls.',
  idle: 'e.g. 10m, 30s.',
  when: 'Opens by itself while this is true.',
};
