/**
 * Which panels are locked. A panel's lock is its own setting (Admin › Panels): it locks while a
 * variable, or another entity, is in a chosen state, whatever dashboard it shows. While locked
 * the server refuses its commands: the command router asks {@link PanelLocks.check} before
 * sending any. People who sign in are never locked, and automations aren't either.
 *
 * The panel's PIN doesn't change what locked it. It only opens that one panel, for the time an
 * admin chose or until it would next lock.
 *
 * When what locks a panel can't be read (its device isn't connected yet, the variable is gone)
 * the panel stays as it was, also across a restart of the server: a lock must not open because
 * something dropped off the network.
 */
import { timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type {
  Actor,
  CommandOrigin,
  EntityId,
  EntityState,
  PanelIdentity,
  PanelLockInfo,
  PanelLockSettings,
  PanelLockState,
} from '@enlighten/core';
import type { CommandFailure, RawCommand } from '../commands/router.ts';
import type { Logger } from '../logger.ts';
import type { StateStore } from '../state/store.ts';

export interface PanelLockConfig extends PanelLockSettings {
  /** 4 to 8 digits. Never sent to anyone, only how long it is. */
  pin?: string;
}

/** What is remembered of a panel across restarts. */
interface Remembered {
  /** What it goes by, to start over when that changes. */
  when: string;
  /** What locks it is in the chosen state. */
  on: boolean;
  /** When it last locked. */
  since?: number;
  /** The PIN opened it: until then, or (null) until it next locks. */
  openUntil?: number | null;
}

export interface PanelLocksOptions {
  store: StateStore;
  /** Each panel's settings, by its id; a panel nobody chose for is left out. */
  settings: () => ReadonlyMap<string, PanelLockConfig>;
  /** The entity a `<device id>/<entity key>` means now (a renamed variable's old name too). */
  resolve: (ref: string) => EntityId;
  /** Entities the emergency buttons of this panel's dashboards use; always allowed. */
  emergencyEntities?: (panel: PanelIdentity) => Set<EntityId>;
  panel?: (id: string) => PanelIdentity | undefined;
  load: () => unknown;
  save: (value: Record<string, Remembered>) => void;
  log: Logger;
}

export class PanelLocks extends EventEmitter<{ changed: [] }> {
  readonly #options: PanelLocksOptions;
  readonly #unsubscribe: () => void;
  #settings: ReadonlyMap<string, PanelLockConfig> = new Map();
  readonly #panels = new Map<string, Remembered>();
  readonly #timers = new Map<string, NodeJS.Timeout>();
  /** The entities that lock panels, with the panels each locks. */
  #sources = new Map<string, string[]>();
  #told = '';

  constructor(options: PanelLocksOptions) {
    super();
    this.#options = options;
    const saved = options.load();
    if (saved && typeof saved === 'object') {
      for (const [id, state] of Object.entries(saved as Record<string, Remembered>)) {
        this.#panels.set(id, state);
      }
    }
    this.#unsubscribe = options.store.subscribe((event) => {
      if (event.type === 'entities') this.refresh();
      else if (event.type === 'state') {
        const panels = this.#sources.get(event.entityId);
        if (!panels) return;
        for (const id of panels) this.#judge(id);
        this.#announce();
      }
    });
    this.refresh();
  }

  close(): void {
    this.#unsubscribe();
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  /** Panels, their settings or the names of variables changed. */
  refresh(): void {
    this.#settings = this.#options.settings();
    this.#sources = new Map();
    for (const [id, { when }] of this.#settings) {
      if (!when) continue;
      const entity = this.#options.resolve(when.entity);
      this.#sources.set(entity, [...(this.#sources.get(entity) ?? []), id]);
    }
    for (const id of this.#panels.keys()) if (!this.#settings.has(id)) this.#panels.delete(id);
    for (const id of this.#settings.keys()) this.#judge(id);
    this.#announce();
  }

  /** Whether what locks the panel is in the chosen state; undefined when that can't be read. */
  #read(config: PanelLockConfig): boolean | undefined {
    if (!config.when) return false;
    const snapshot = this.#options.store.get(this.#options.resolve(config.when.entity));
    return snapshot && matches(snapshot.state, config.when.is);
  }

  #judge(id: string): void {
    const config = this.#settings.get(id)!;
    const when = JSON.stringify(config.when);
    let panel = this.#panels.get(id);
    if (panel?.when !== when) panel = { when, on: false };
    const on = this.#read(config) ?? panel.on;
    if (on !== panel.on) panel = on ? { when, on, since: Date.now() } : { when, on };
    this.#panels.set(id, panel);
    this.#schedule(id);
  }

  /** Lock the panel again when the time its PIN gave it is over. */
  #schedule(id: string): void {
    clearTimeout(this.#timers.get(id));
    this.#timers.delete(id);
    const until = this.#panels.get(id)?.openUntil;
    if (typeof until !== 'number') return;
    const left = until - Date.now();
    if (left <= 0) return this.#close(id);
    const timer = setTimeout(() => {
      this.#close(id);
      this.#announce();
    }, left);
    timer.unref();
    this.#timers.set(id, timer);
  }

  #close(id: string): void {
    const panel = this.#panels.get(id);
    if (!panel || panel.openUntil === undefined) return;
    delete panel.openUntil;
    panel.since = Date.now();
    clearTimeout(this.#timers.get(id));
    this.#timers.delete(id);
  }

  /** Save, and tell whoever listens, if anything they can see changed. */
  #announce(): void {
    const now = JSON.stringify([
      [...this.#panels],
      [...this.#settings.keys()].map((id) => this.#state(id)),
    ]);
    if (now === this.#told) return;
    this.#told = now;
    this.#options.save(Object.fromEntries(this.#panels));
    this.emit('changed');
  }

  #state(id: string): PanelLockState {
    const config = this.#settings.get(id);
    const panel = this.#panels.get(id);
    if (!config || !panel) return { locked: false };
    const open = panel.openUntil !== undefined;
    return {
      locked: panel.on && !open,
      ...(panel.on && !open && panel.since !== undefined ? { since: panel.since } : {}),
      ...(open ? { openUntil: panel.openUntil! } : {}),
      ...(config.pin ? { pinLength: config.pin.length, relockMinutes: config.relockMinutes } : {}),
    };
  }

  /** The lock as this connection sees it. A person is never locked. */
  stateFor(actor: Actor | undefined): PanelLockState {
    return actor?.kind === 'panel' ? this.#state(actor.id) : { locked: false };
  }

  /** For the admin pages; undefined until an admin has chosen what locks the panel. */
  info(id: string): PanelLockInfo | undefined {
    const config = this.#settings.get(id);
    if (!config) return undefined;
    const { locked, openUntil } = this.#state(id);
    return {
      when: config.when,
      relockMinutes: config.relockMinutes,
      hasPin: config.pin !== undefined,
      locked,
      ...(openUntil === undefined ? {} : { openUntil }),
      ...(this.#read(config) === undefined ? { unreadable: true } : {}),
    };
  }

  /** The panels that go by this device, or by one entity of it. */
  usedBy(deviceId: string, key?: string): string[] {
    const { resolve } = this.#options;
    return [...this.#settings]
      .filter(([, { when }]) => {
        if (!when) return false;
        return key === undefined
          ? when.entity.startsWith(`${deviceId}/`)
          : resolve(when.entity) === resolve(`${deviceId}/${key}`);
      })
      .map(([id]) => id);
  }

  /** Someone typed a PIN on the panel; undefined when it has none. */
  unlock(id: string, pin: string): boolean | undefined {
    const config = this.#settings.get(id);
    if (!config?.pin) return undefined;
    const expected = Buffer.from(config.pin);
    const given = Buffer.from(pin);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
    const panel = this.#panels.get(id);
    if (panel?.on) {
      panel.openUntil =
        config.relockMinutes === null ? null : Date.now() + config.relockMinutes * 60_000;
      this.#schedule(id);
      this.#announce();
    }
    return true;
  }

  /** End what the PIN opened early. */
  lockAgain(id: string): void {
    this.#close(id);
    this.#announce();
  }

  /** The router's guard: refuse a locked panel's command, except its emergency buttons'. */
  check = (command: RawCommand, origin: CommandOrigin): CommandFailure | undefined => {
    if (origin.kind !== 'client') return undefined;
    const actor = origin.actor;
    if (!actor || !this.stateFor(actor).locked) return undefined;
    const panel = this.#options.panel?.(actor.id) ?? { id: actor.id, name: actor.name };
    const emergency = this.#options.emergencyEntities?.(panel);
    if (emergency?.has(command.entityId as EntityId)) return undefined;
    return { ok: false, error: { code: 'locked', message: 'This panel is locked' } };
  };
}

/** `is` against what the entity can be: on or off, or the chosen option. */
function matches(state: EntityState, is: boolean | string): boolean | undefined {
  if (typeof is === 'string') {
    const choice = state['source-select'];
    return choice && choice.selected === is;
  }
  if (state.power) {
    if (state.power.state === 'unknown') return undefined;
    return (state.power.state === 'on' || state.power.state === 'turning-on') === is;
  }
  return state.switch && state.switch.on === is;
}
