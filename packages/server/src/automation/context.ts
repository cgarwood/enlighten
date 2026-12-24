/**
 * What triggers, conditions and running actions need from the server, and the helpers they
 * share for reading entities and templates.
 */
import type { CommandOrigin, CommandResult, EntityId } from '@enlighten/core';
import {
  entityView,
  evaluateTemplate,
  mapKey,
  readPath,
  type EntityView,
} from '@enlighten/core/dashboard';
import type { RawCommand } from '../commands/router.ts';
import type { Logger } from '../logger.ts';
import type { StateStore } from '../state/store.ts';

export interface EngineContext {
  store: StateStore;
  /** An entity reference (alias, `device/key`, full id) to its id. */
  resolve(ref: string): EntityId | undefined;
  /** A device id or label slug to the device's id. */
  resolveDevice(ref: string): string | undefined;
  /**
   * The equipment in a room (Admin › Rooms), by the room's id: its devices' entities and those
   * placed there themselves, not the server's own. Undefined when there is no such room.
   */
  roomEntities?(room: string): EntityId[] | undefined;
  execute(command: RawCommand, origin: CommandOrigin): Promise<CommandResult>;
  /** Called once, when the server has started. */
  onStartup(listener: () => void): () => void;
  log: Logger;
  /** Values templates can read, e.g. `trigger` in a run an automation's trigger started. */
  vars?: Record<string, unknown>;
}

/** The same context with template variables, for one run. */
export function withVars(ctx: EngineContext, vars: Record<string, unknown> | undefined) {
  return vars === undefined ? ctx : { ...ctx, vars };
}

export function viewOf(ctx: EngineContext, ref: string): EntityView | null {
  const id = ctx.resolve(ref);
  const snapshot = id === undefined ? undefined : ctx.store.get(id);
  return snapshot ? entityView(snapshot) : null;
}

/** An entity's name for people, from a reference or id. */
export function nameOf(ctx: EngineContext, ref: string): string {
  const id = ctx.resolve(ref);
  return (id && ctx.store.get(id)?.definition.name) ?? ref;
}

/** A value for people: switches are `on` and `off`, as in config, and numbers are short. */
export function show(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'number') return String(Math.round(value * 1000) / 1000);
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** The value a trigger or condition compares: `value` path, else the entity's main value. */
export function valueOf(view: EntityView | null, path: string | undefined): unknown {
  if (!view) return undefined;
  return path ? readPath(view, path) : view.value;
}

/**
 * Whether a value matches what config wrote. Compared as text, so `3` matches "3"; `on` and
 * `off` also match true and false, as Home Assistant writes switch states.
 */
export function matches(value: unknown, expected: unknown): boolean {
  if (typeof value === 'boolean' && typeof expected === 'string') {
    if (expected === 'on') return value;
    if (expected === 'off') return !value;
  }
  return mapKey(value) === mapKey(expected);
}

export function matchesAny(value: unknown, expected: unknown): boolean {
  return Array.isArray(expected)
    ? expected.some((e) => matches(value, e))
    : matches(value, expected);
}

/** Evaluate a template; errors are logged and give undefined. */
export function template(ctx: EngineContext, text: string): unknown {
  const result = evaluateTemplate(text, {
    entity: (ref) => viewOf(ctx, ref),
    room: (ref) => {
      const id = ctx.resolve(ref);
      return (id && ctx.store.get(id)?.definition.room) || null;
    },
    roomEntities: (room) => ctx.roomEntities?.(room) ?? [],
    ...(ctx.vars ? { vars: ctx.vars } : {}),
  });
  if (result.ok) return result.value;
  ctx.log.warn(`Template failed: ${result.error} (${text})`);
  return undefined;
}

/** Replace templates anywhere in a value, e.g. an action's `data`. */
export function renderTemplates(ctx: EngineContext, value: unknown): unknown {
  if (typeof value === 'string') return value.includes('{{') ? template(ctx, value) : value;
  if (Array.isArray(value)) return value.map((item) => renderTemplates(ctx, item));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, renderTemplates(ctx, item)]),
    );
  }
  return value;
}

export const asList = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];
