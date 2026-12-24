/**
 * Template expressions in dashboard config: `"{{ entity('vip1').mute.muted ? 'Muted' : 'Live' }}"`.
 *
 * Expressions use Jexl, a small sandboxed language: they can read the values they are given and
 * call the functions and transforms registered here, and nothing else (no DOM, no network, no
 * globals). A string that is exactly one `{{ … }}` evaluates to the expression's own value (a
 * number, a boolean, an object); any other string containing `{{ … }}` is text with the
 * results interpolated.
 *
 * In scope:
 *
 * | Name | Value |
 * | --- | --- |
 * | `entity(ref)` | the entity's {@link EntityView}, or `null` when it is unknown |
 * | `state(ref)` | shorthand for `entity(ref).value` |
 * | `self` | the widget's own entity view |
 * | `slots` | each slot's entity view: `slots.mute.mute.muted` |
 * | `now()` | the time in ms; it does not make the expression re-evaluate as time passes |
 * | `room(ref)` | the id of the entity's room (Admin › Rooms), or `null` |
 * | `room_name(ref)` | the name of the entity's room, or `null` |
 * | `room_entities(room)` | the ids of the entities in a room, by the room's id (`[]` if none) |
 *
 * Transforms: `upper`, `lower`, `round(digits)`, `fixed(digits)`, `percent`, `db`,
 * `default(fallback)`, `clamp(min, max)`, `length`, `join(separator)`.
 */
import jexlModule from 'jexl';
import type { EntityView } from './views.ts';

const { Jexl } = jexlModule as unknown as { Jexl: new () => JexlInstance };

interface JexlExpression {
  evalSync(context?: Record<string, unknown>): unknown;
  _getAst(): unknown;
}
interface JexlInstance {
  compile(expression: string): JexlExpression;
  addFunction(name: string, fn: (...args: never[]) => unknown): void;
  addTransform(name: string, fn: (value: never, ...args: never[]) => unknown): void;
}

/** What an expression can read while it is evaluated. */
export interface ExpressionScope {
  entity(ref: string): EntityView | null;
  self?: EntityView | null;
  slots?: Record<string, EntityView | null>;
  /** Named values, such as an automation's `trigger`. */
  vars?: Record<string, unknown>;
  /** The room an entity is in, or null. Without it, `room()` gives null. */
  room?(ref: string): { id: string; name: string } | null;
  /** The ids of the entities in a room. Without it, `room_entities()` gives `[]`. */
  roomEntities?(room: string): string[];
}

const TEMPLATE = /\{\{([\s\S]*?)\}\}/g;
const WHOLE_TEMPLATE = /^\s*\{\{([\s\S]*?)\}\}\s*$/;

export function isTemplate(value: unknown): value is string {
  return typeof value === 'string' && value.includes('{{');
}

/** The expressions inside a template string. */
export function templateExpressions(template: string): string[] {
  return [...template.matchAll(TEMPLATE)].map((m) => (m[1] ?? '').trim());
}

// Functions are registered once on the language; they reach the scope of the evaluation in
// progress through this variable. Evaluation is synchronous, so one scope is active at a time.
let current: ExpressionScope | undefined;

const jexl = new Jexl();
jexl.addFunction('entity', (ref: string) => current?.entity(String(ref)) ?? null);
jexl.addFunction('state', (ref: string) => current?.entity(String(ref))?.value ?? null);
jexl.addFunction('now', () => Date.now());
jexl.addFunction('room', (ref: string) => current?.room?.(String(ref))?.id ?? null);
jexl.addFunction('room_name', (ref: string) => current?.room?.(String(ref))?.name ?? null);
jexl.addFunction('room_entities', (room: string) => current?.roomEntities?.(String(room)) ?? []);
jexl.addFunction('min', (...values: number[]) => Math.min(...values));
jexl.addFunction('max', (...values: number[]) => Math.max(...values));

const num = (value: unknown) => (typeof value === 'number' ? value : Number(value));
jexl.addTransform('upper', (value: unknown) => String(value ?? '').toUpperCase());
jexl.addTransform('lower', (value: unknown) => String(value ?? '').toLowerCase());
jexl.addTransform('round', (value: unknown, digits: number = 0) => {
  const factor = 10 ** digits;
  return Math.round(num(value) * factor) / factor;
});
jexl.addTransform('fixed', (value: unknown, digits: number = 0) => num(value).toFixed(digits));
jexl.addTransform('percent', (value: unknown) => `${Math.round(num(value) * 100)}%`);
jexl.addTransform('db', (value: unknown) => formatDb(num(value)));
jexl.addTransform('default', (value: unknown, fallback: unknown) =>
  value === null || value === undefined || value === '' ? fallback : value,
);
jexl.addTransform('clamp', (value: unknown, min: number, max: number) =>
  Math.min(max, Math.max(min, num(value))),
);
jexl.addTransform('length', (value: unknown) =>
  Array.isArray(value) || typeof value === 'string' ? value.length : 0,
);
jexl.addTransform('join', (value: unknown, separator: string = ', ') =>
  Array.isArray(value) ? value.join(separator) : String(value ?? ''),
);

/** dB for display: `+2.5`, `−12.0`, `−∞`. */
export function formatDb(db: number | undefined): string {
  if (db === undefined || Number.isNaN(db)) return '';
  if (db === -Infinity || db <= -90) return '−∞';
  const sign = db > 0 ? '+' : db < 0 ? '−' : '';
  return `${sign}${Math.abs(db).toFixed(1)}`;
}

const compiled = new Map<string, JexlExpression>();

/** Compile an expression, or throw with Jexl's message if it is not valid. */
export function compileExpression(expression: string): JexlExpression {
  let result = compiled.get(expression);
  if (!result) {
    result = jexl.compile(expression);
    result._getAst(); // Jexl compiles lazily; force it so syntax errors surface here.
    compiled.set(expression, result);
  }
  return result;
}

/** Check every expression in a template; returns the first error, or undefined. */
export function checkTemplate(template: string): string | undefined {
  for (const expression of templateExpressions(template)) {
    if (expression === '') return 'Empty {{ }}';
    try {
      compileExpression(expression);
    } catch (error) {
      return `${error instanceof Error ? error.message : String(error)} in {{ ${expression} }}`;
    }
  }
  return undefined;
}

/** Functions whose first argument is an entity reference. */
const REF_FUNCTIONS = new Set(['entity', 'state', 'room', 'room_name']);
/** Functions whose first argument is a room id. */
const ROOM_FUNCTIONS = new Set(['room_entities']);

/**
 * The entity references an expression reads with a literal argument, e.g. `vip1` in
 * `entity('vip1')`. The server checks them and subscribes panels to them. References built at
 * run time are not found, but still work.
 */
export function expressionRefs(template: string): string[] {
  return literalArguments(template, REF_FUNCTIONS);
}

/** The room ids an expression names with a literal argument, e.g. `kids-room` in `room_entities('kids-room')`. */
export function expressionRooms(template: string): string[] {
  return literalArguments(template, ROOM_FUNCTIONS);
}

function literalArguments(template: string, functions: ReadonlySet<string>): string[] {
  const refs = new Set<string>();
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const n = node as { type?: string; name?: string; args?: { type?: string; value?: unknown }[] };
    if (n.type === 'FunctionCall' && n.name !== undefined && functions.has(n.name)) {
      const first = n.args?.[0];
      if (first?.type === 'Literal' && typeof first.value === 'string') refs.add(first.value);
    }
    Object.values(node).forEach(walk);
  };
  for (const expression of templateExpressions(template)) {
    try {
      walk(compileExpression(expression)._getAst());
    } catch {
      // Reported by checkTemplate.
    }
  }
  return [...refs];
}

export type EvaluationResult = { ok: true; value: unknown } | { ok: false; error: string };

/** Evaluate a template string in a scope. */
export function evaluateTemplate(template: string, scope: ExpressionScope): EvaluationResult {
  const previous = current;
  current = scope;
  const context = { ...scope.vars, self: scope.self ?? null, slots: scope.slots ?? {} };
  try {
    const whole = WHOLE_TEMPLATE.exec(template);
    if (whole && !(whole[1] ?? '').includes('}}')) {
      return { ok: true, value: compileExpression((whole[1] ?? '').trim()).evalSync(context) };
    }
    const text = template.replace(TEMPLATE, (_, expression: string) => {
      const value = compileExpression(expression.trim()).evalSync(context);
      return value === null || value === undefined ? '' : String(value);
    });
    return { ok: true, value: text };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    current = previous;
  }
}
