/**
 * The room's service lock: while it is on, the panels it applies to can't change anything
 * except what stays allowed, so a stage panel can't override the booth mid-service.
 *
 * It is enforced here, in the server (the command router asks {@link ServiceLock.check} before
 * sending any command), not only by the lock screen panels show. People who sign in
 * (technicians, admins) are never locked: that is how a technician overrides it "from their
 * account". A panel where someone enters the dashboard's PIN is let off until the lock is next
 * turned off.
 *
 * Which panels it applies to and what stays allowed come from `service-lock.yaml`; whether it
 * is on is the `service-lock` entity, kept across restarts.
 */
import { EventEmitter } from 'node:events';
import {
  listsPanel,
  type Actor,
  type CommandOrigin,
  type EntityId,
  type PanelIdentity,
} from '@enlighten/core';
import type { CommandFailure, RawCommand } from '../commands/router.ts';
import type { Logger } from '../logger.ts';
import type { SystemDevice, SystemEntity, SystemEntitySource } from './system-device.ts';

export const SERVICE_LOCK_KEY = 'service-lock';

export interface ServiceLockRules {
  panels: 'all' | string[];
  /** Rooms whose panels (by their home room) it holds too. */
  rooms?: Set<string>;
  /** Entity ids locked panels may still control. */
  allow: Set<string>;
}

export interface ServiceLockOptions {
  device: SystemDevice;
  log: Logger;
  load: () => unknown;
  save: (value: { on: boolean; since: number | null }) => void;
  /** The panel as it is now; a connection only knows the name it had when it connected. */
  panel?: (id: string) => PanelIdentity | undefined;
  /** Entities the emergency buttons of this panel's dashboards use; always allowed. */
  emergencyEntities?: (panel: PanelIdentity) => Set<EntityId>;
}

export interface PanelLockState {
  locked: boolean;
  since?: number;
}

export class ServiceLock extends EventEmitter<{ changed: [] }> implements SystemEntitySource {
  readonly #options: ServiceLockOptions;
  #on = false;
  #since: number | null = null;
  #rules: ServiceLockRules = { panels: 'all', allow: new Set() };
  /** Panels let off with a PIN until the lock next turns off. */
  readonly #exempt = new Set<string>();

  constructor(options: ServiceLockOptions) {
    super();
    this.#options = options;
    const saved = options.load() as { on?: unknown; since?: unknown } | undefined;
    if (saved?.on === true) {
      this.#on = true;
      this.#since = typeof saved.since === 'number' ? saved.since : Date.now();
    }
    options.device.addSource(this);
    this.#publish();
  }

  get isOn(): boolean {
    return this.#on;
  }

  entities(): SystemEntity[] {
    return [
      {
        definition: { key: SERVICE_LOCK_KEY, name: 'Service lock', capabilities: { switch: {} } },
        handle: (command) => {
          if (command.capability !== 'switch') {
            return { ok: false, error: { code: 'unsupported', message: 'Not supported' } };
          }
          this.set(command.action === 'toggle' ? !this.#on : command.params.on);
          return { ok: true };
        },
      },
    ];
  }

  setRules(rules: ServiceLockRules): void {
    this.#rules = rules;
    this.emit('changed');
  }

  set(on: boolean): void {
    if (on === this.#on) return;
    this.#on = on;
    this.#since = on ? Date.now() : null;
    this.#exempt.clear();
    this.#options.save({ on, since: this.#since });
    this.#options.log.info(`Service lock ${on ? 'on' : 'off'}`);
    this.#publish();
    this.emit('changed');
  }

  /** Someone entered the PIN on this panel: let it off until the lock next turns off. */
  exempt(panelId: string): void {
    if (!this.#on || this.#exempt.has(panelId)) return;
    this.#exempt.add(panelId);
    this.emit('changed');
  }

  /** A panel was adopted, renamed or removed: the rules may hold different ones now. */
  panelsChanged(): void {
    this.emit('changed');
  }

  #panel(actor: Actor): PanelIdentity {
    return this.#options.panel?.(actor.id) ?? { id: actor.id, name: actor.name };
  }

  /** Whether the rules name this panel, by name, id or home room (whether or not it is on). */
  holds(panel: PanelIdentity): boolean {
    return (
      listsPanel(this.#rules.panels, panel) ||
      (panel.room !== undefined && (this.#rules.rooms?.has(panel.room) ?? false))
    );
  }

  /**
   * Whether the rules hold any panel in this room: every panel (`all`), the room's own, or a
   * panel listed by name whose home room it is. For the building overview.
   */
  holdsRoom(room: string, panels: readonly PanelIdentity[]): boolean {
    if (this.#rules.panels === 'all' || this.#rules.rooms?.has(room)) return true;
    return panels.some((panel) => panel.room === room && this.holds(panel));
  }

  /** Whether the lock holds this connection's person or panel right now. */
  stateFor(actor: Actor | undefined): PanelLockState {
    if (!this.#on || actor?.kind !== 'panel') return { locked: false };
    if (this.#exempt.has(actor.id)) return { locked: false };
    if (!this.holds(this.#panel(actor))) return { locked: false };
    return { locked: true, ...(this.#since === null ? {} : { since: this.#since }) };
  }

  /** The router's guard: refuse a locked panel's command unless its entity stays allowed. */
  check = (command: RawCommand, origin: CommandOrigin): CommandFailure | undefined => {
    if (origin.kind !== 'client') return undefined;
    const actor = origin.actor;
    if (!this.stateFor(actor).locked || !actor) return undefined;
    if (this.#rules.allow.has(command.entityId)) return undefined;
    const emergency = this.#options.emergencyEntities?.(this.#panel(actor));
    if (emergency?.has(command.entityId as EntityId)) return undefined;
    return {
      ok: false,
      error: { code: 'locked', message: 'This panel is locked during the service' },
    };
  };

  #publish(): void {
    this.#options.device.setState(SERVICE_LOCK_KEY, 'switch', { on: this.#on });
  }
}
