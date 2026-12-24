/**
 * Evaluating dynamic config values: static values, template strings, state maps and
 * conditions. Panels call these inside reactive computations, so a value re-evaluates whenever
 * an entity it read changes.
 */
import { evaluateTemplate, isTemplate } from './expressions.ts';
import type { Condition, EntityCondition, StateMap } from './schema.ts';
import { mapKey, readPath, type EntityView } from './views.ts';

export interface WidgetScope {
  /** Resolve a reference (alias, device/key or full id) to its view. */
  entity(ref: string): EntityView | null;
  /** The widget's own entity. */
  self: EntityView | null;
  /** Each of the widget's slots. A state map or condition may name a slot instead of an entity. */
  slots: Record<string, EntityView | null>;
  /** Called with the message when a template fails; the value falls back to undefined. */
  onError?: (message: string) => void;
  /** The room an entity is in, for `room()` and `room_name()`. */
  room?(ref: string): { id: string; name: string } | null;
  /** The entities in a room that this panel knows of, for `room_entities()`. */
  roomEntities?(room: string): string[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function isStateMap(value: unknown): value is StateMap {
  return isObject(value) && isObject(value.map);
}

function target(ref: string | undefined, scope: WidgetScope): EntityView | null {
  if (ref === undefined) return scope.self;
  if (Object.hasOwn(scope.slots, ref)) return scope.slots[ref] ?? null;
  return scope.entity(ref);
}

/** The value of a static value, template string or state map. */
export function evaluateValue(value: unknown, scope: WidgetScope): unknown {
  if (isTemplate(value)) {
    const result = evaluateTemplate(value, {
      entity: (ref) => scope.entity(ref),
      self: scope.self,
      slots: scope.slots,
      ...(scope.room ? { room: (ref: string) => scope.room!(ref) } : {}),
      ...(scope.roomEntities ? { roomEntities: (room: string) => scope.roomEntities!(room) } : {}),
    });
    if (result.ok) return result.value;
    scope.onError?.(`${result.error} (${value})`);
    return undefined;
  }
  if (isStateMap(value)) {
    const view = target(value.entity, scope);
    const current = view ? (value.value ? readPath(view, value.value) : view.value) : undefined;
    const key = mapKey(current);
    const picked = Object.hasOwn(value.map, key) ? value.map[key] : value.map.default;
    return evaluateValue(picked, scope);
  }
  return value;
}

/** Loose equality for config values: `true` matches "true", 3 matches "3". */
const same = (a: unknown, b: unknown) => mapKey(a) === mapKey(b);

function entityCondition(condition: EntityCondition, scope: WidgetScope): boolean {
  const view = target(condition.entity, scope);
  if (!view) return false;
  const value = condition.value ? readPath(view, condition.value) : view.value;
  if (condition.state !== undefined && !same(value, condition.state)) return false;
  if (condition.not !== undefined && same(value, condition.not)) return false;
  if (condition.above !== undefined && !(Number(value) > condition.above)) return false;
  if (condition.below !== undefined && !(Number(value) < condition.below)) return false;
  if (condition.in !== undefined && !condition.in.some((option) => same(value, option)))
    return false;
  return true;
}

export function evaluateCondition(condition: Condition, scope: WidgetScope): boolean {
  if (typeof condition === 'string') return Boolean(evaluateValue(condition, scope));
  if ('conditions' in condition) {
    const results = condition.conditions.map((c) => evaluateCondition(c, scope));
    return condition.match === 'any' ? results.some(Boolean) : results.every(Boolean);
  }
  return entityCondition(condition, scope);
}

/** A dynamic boolean: a boolean, template, state map or condition. Undefined stays undefined. */
export function evaluateBoolean(value: unknown, scope: WidgetScope): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'boolean') return value;
  if (isStateMap(value)) return Boolean(evaluateValue(value, scope));
  return evaluateCondition(value as Condition, scope);
}

/** `$danger` → `var(--danger)`: the shorthand for theme tokens in colours and styles. */
export function tokenValue(value: unknown): unknown {
  if (typeof value === 'string' && /^\$[a-z][a-z0-9-]*$/.test(value)) {
    return `var(--${value.slice(1)})`;
  }
  return value;
}
