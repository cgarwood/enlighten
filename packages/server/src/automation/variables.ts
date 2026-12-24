/**
 * Enlighten's own variables: each is the entity `variable.<id>` on the built-in Enlighten
 * device, with the capability of its type (see core's variables.ts), so panels bind to it with
 * the usual widgets and automations set it with the usual actions (`switch.set`, `number.set`,
 * `source-select.select`...).
 *
 * Definitions and values are kept in the database. Each variable says who may change it from a
 * panel or an account; the command router asks {@link VariableService.check} before every
 * command, and automations and scripts always may. Connections are told which variables they
 * may only look at ({@link VariableService.readOnlyFor}) so panels grey them out.
 */
import { EventEmitter } from 'node:events';
import {
  commandValue,
  initialValue,
  listsPanel,
  parseEntityId,
  repairVariableValue,
  variableCapabilities,
  variableCapability,
  variableKey,
  VariableDefinitionSchema,
  variableState,
  type Actor,
  type CommandOrigin,
  type CommandResult,
  type EntityId,
  type LocalCommand,
  type PanelIdentity,
  type UserRole,
  type VariableDefinition,
  type VariableInfo,
  type VariableValue,
} from '@enlighten/core';
import { z } from 'zod';
import type { CommandFailure, RawCommand } from '../commands/router.ts';
import type { StoredVariable, VariableStore } from '../db/variables.ts';
import type { Logger } from '../logger.ts';
import {
  SYSTEM_DEVICE_ID,
  type SystemDevice,
  type SystemEntity,
  type SystemEntitySource,
} from './system-device.ts';

export class VariableError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface VariableServiceOptions {
  store: Pick<VariableStore, 'list' | 'create' | 'update' | 'setValue' | 'delete' | 'reorder'>;
  device: SystemDevice;
  log: Logger;
  /** A signed-in person's role, by user id; undefined if there is no such user. */
  role?: (userId: string) => UserRole | undefined;
  /** A panel as it is now, with its former names; a connection only knows its name then. */
  panel?: (id: string) => PanelIdentity | undefined;
}

/** Why a connection may not change a variable, in a few words for the panel. */
const REASONS = {
  technicians: 'Technicians only',
  admins: 'Admins only',
  panels: 'Not on this panel',
} as const;

export class VariableService
  extends EventEmitter<{ changed: []; access: [] }>
  implements SystemEntitySource
{
  readonly #options: VariableServiceOptions;
  #vars: StoredVariable[] = [];

  constructor(options: VariableServiceOptions) {
    super();
    this.#options = options;
    this.#vars = this.#load();
    options.device.addSource(this);
    for (const v of this.#vars) this.#publish(v);
  }

  /** Read every variable from the database again, e.g. after an import. */
  reload(): void {
    this.#vars = this.#load();
    this.#definitionsChanged();
  }

  #load(): StoredVariable[] {
    // A value that no longer fits (a hand-edited row, an old file) is repaired on the way in.
    return this.#options.store.list().map((v) => {
      const value = repairVariableValue(v.definition, v.value);
      return value === v.value ? v : { ...v, value };
    });
  }

  // --- entities -----------------------------------------------------------------------------

  entities(): SystemEntity[] {
    return this.#vars.map((v) => ({
      definition: {
        key: variableKey(v.definition.id),
        name: v.definition.name,
        capabilities: variableCapabilities(v.definition),
      },
      handle: (command, origin) => this.#command(v.definition.id, command, origin),
    }));
  }

  #command(id: string, command: LocalCommand, origin: CommandOrigin | undefined): CommandResult {
    const v = this.#find(id);
    if (!v) return { ok: false, error: { code: 'unknown_entity', message: `No variable "${id}"` } };
    const next = commandValue(
      v.definition,
      v.value,
      command.capability,
      command.action,
      command.params as Record<string, unknown>,
    );
    if (!next.ok) {
      return {
        ok: false,
        error: { code: 'invalid_params', message: `${v.definition.name} ${next.error}` },
      };
    }
    this.#set(v, next.value, by(origin));
    return { ok: true };
  }

  #set(v: StoredVariable, value: VariableValue, who: string | undefined): void {
    if (value === v.value) return;
    const at = Date.now();
    v.value = value;
    v.changedAt = at;
    if (who === undefined) delete v.changedBy;
    else v.changedBy = who;
    this.#options.store.setValue(v.definition.id, value, at, who);
    this.#publish(v);
  }

  #publish(v: StoredVariable): void {
    const capability = variableCapability(v.definition.type);
    this.#options.device.setState(
      variableKey(v.definition.id),
      capability,
      variableState(v.definition, v.value),
    );
  }

  // --- reading --------------------------------------------------------------------------------

  list(): VariableInfo[] {
    return this.#vars.map((v) => this.#info(v));
  }

  get(id: string): VariableInfo | undefined {
    const v = this.#find(id);
    return v && this.#info(v);
  }

  #info(v: StoredVariable): VariableInfo {
    return {
      ...v.definition,
      entityId: this.#options.device.entityId(variableKey(v.definition.id)),
      value: v.value,
      ...(v.changedAt !== undefined ? { changedAt: v.changedAt } : {}),
      ...(v.changedBy !== undefined ? { changedBy: v.changedBy } : {}),
      formerIds: v.formerIds,
    };
  }

  #find(id: string): StoredVariable | undefined {
    return this.#vars.find((v) => v.definition.id === id);
  }

  /**
   * The names config can use, as aliases for the Enlighten device's entity keys:
   * `variable.walk_in` for each variable, and the ids it had before.
   */
  aliases(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const v of this.#vars) {
      const key = variableKey(v.definition.id);
      for (const former of v.formerIds) out[variableKey(former)] = key;
    }
    for (const v of this.#vars) out[variableKey(v.definition.id)] = variableKey(v.definition.id);
    return out;
  }

  // --- changing definitions ---------------------------------------------------------------

  create(input: unknown): VariableInfo {
    const definition = this.#parse(input);
    if (this.#find(definition.id)) {
      throw new VariableError(409, `There is already a variable "${definition.id}"`);
    }
    this.#options.store.create(definition, initialValue(definition));
    this.#options.log.info(`Variable ${definition.id} added`);
    this.reload();
    return this.get(definition.id)!;
  }

  /** Change a definition; the value is kept where it still fits, else repaired. */
  update(id: string, input: unknown): VariableInfo {
    const current = this.#find(id);
    if (!current) throw new VariableError(404, `No variable "${id}"`);
    const definition = this.#parse(input);
    if (definition.id !== id && this.#find(definition.id)) {
      throw new VariableError(409, `There is already a variable "${definition.id}"`);
    }
    const typeChanged = definition.type !== current.definition.type;
    const value = typeChanged
      ? initialValue(definition)
      : repairVariableValue(definition, current.value);
    this.#options.store.update(id, definition, value);
    if (definition.id !== id) this.#options.log.info(`Variable ${id} renamed to ${definition.id}`);
    this.reload();
    return this.get(definition.id)!;
  }

  remove(id: string): void {
    if (!this.#options.store.delete(id)) throw new VariableError(404, `No variable "${id}"`);
    this.#options.log.info(`Variable ${id} removed`);
    this.reload();
  }

  reorder(ids: string[]): VariableInfo[] {
    const unknown = ids.find((id) => !this.#find(id));
    if (unknown !== undefined) throw new VariableError(404, `No variable "${unknown}"`);
    this.#options.store.reorder(ids);
    this.reload();
    return this.list();
  }

  #parse(input: unknown): VariableDefinition {
    const parsed = VariableDefinitionSchema.safeParse(input);
    if (!parsed.success) {
      throw new VariableError(400, z.prettifyError(parsed.error));
    }
    return parsed.data;
  }

  #definitionsChanged(): void {
    this.#options.device.refresh();
    for (const v of this.#vars) this.#publish(v);
    this.emit('changed');
    this.emit('access');
  }

  /** Panels were adopted, renamed or removed: who may change what can differ. */
  panelsChanged(): void {
    this.emit('access');
  }

  // --- who may change them ------------------------------------------------------------------

  /** Why this person or panel may not change the variable; undefined when they may. */
  #refusal(def: VariableDefinition, actor: Actor | undefined): string | undefined {
    if (def.change === 'anyone') return undefined;
    if (actor?.kind === 'user') {
      const role = this.#options.role?.(actor.id);
      if (role === 'admin') return undefined;
      if (role === 'technician' && def.change === 'technicians') return undefined;
      return REASONS[def.change];
    }
    if (actor?.kind === 'panel' && def.change === 'panels') {
      const panel = this.#options.panel?.(actor.id) ?? { id: actor.id, name: actor.name };
      return listsPanel(def.panels ?? [], panel) ? undefined : REASONS.panels;
    }
    return REASONS[def.change];
  }

  /** The router's guard: refuse a command from a panel or person the variable leaves out. */
  check = (command: RawCommand, origin: CommandOrigin): CommandFailure | undefined => {
    if (origin.kind !== 'client') return undefined;
    const parts = parseEntityId(command.entityId);
    if (parts?.device !== SYSTEM_DEVICE_ID || !parts.entity.startsWith('variable.'))
      return undefined;
    const v = this.#find(parts.entity.slice('variable.'.length));
    if (!v) return undefined;
    const reason = this.#refusal(v.definition, origin.actor);
    if (reason === undefined) return undefined;
    const who = {
      technicians: 'technicians who are signed in',
      admins: 'admins',
      panels: `the panel${(v.definition.panels?.length ?? 0) > 1 ? 's' : ''} ${(v.definition.panels ?? []).join(', ')}`,
    }[v.definition.change as 'technicians' | 'admins' | 'panels'];
    return {
      ok: false,
      error: { code: 'not_allowed', message: `Only ${who} can change ${v.definition.name}` },
    };
  };

  /** The variables this connection may see but not change, by entity id, with why. */
  readOnlyFor(actor: Actor | undefined): Record<EntityId, string> {
    const out: Record<EntityId, string> = {};
    for (const v of this.#vars) {
      const reason = this.#refusal(v.definition, actor);
      if (reason !== undefined) {
        out[this.#options.device.entityId(variableKey(v.definition.id)) as EntityId] = reason;
      }
    }
    return out;
  }
}

/** Who changed it: the panel or person, or the automation or script. */
function by(origin: CommandOrigin | undefined): string | undefined {
  if (!origin) return undefined;
  if (origin.kind === 'client') return origin.actor?.name;
  if (origin.kind === 'automation') return origin.automationId;
  return undefined;
}
