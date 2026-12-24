/**
 * One checklist (`checklist.<id>`): its ticks, kept in the database so every panel sees the same
 * list and a restart keeps it, and the items that tick themselves off when their `until` turns
 * true.
 *
 * An automatic item ticks when its expression *turns* true, so unticking one by hand while it is
 * still true leaves it unticked until it turns false and true again. A reset clears every tick
 * and looks again, so what is still true ticks straight away.
 */
import type { ChecklistMeta, ChecklistState, CommandResult } from '@enlighten/core';
import type { ChecklistConfig, ChecklistItem } from '@enlighten/core/automation';
import type { ChecklistTick, ChecklistTicks } from '../db/checklist-ticks.ts';
import { template, type EngineContext } from './context.ts';

export interface ChecklistOptions {
  /** The entity key, e.g. `checklist.between_services`. */
  key: string;
  /** What its ticks are stored under: the id, e.g. `between_services`. */
  id: string;
  config: ChecklistConfig;
  ctx: EngineContext;
  ticks: ChecklistTicks;
  publish: (state: ChecklistState) => void;
}

/** What panels draw: the sections and items, without the expressions. */
export function checklistMeta(config: ChecklistConfig): ChecklistMeta {
  return {
    sections: config.sections.map((section) => ({
      ...(section.title === undefined ? {} : { title: section.title }),
      items: section.items.map((item) => ({
        id: item.id,
        title: item.title,
        ...(item.help === undefined ? {} : { help: item.help }),
        ...(item.optional ? { optional: true } : {}),
        ...(item.until === undefined ? {} : { auto: true }),
      })),
    })),
  };
}

export class Checklist {
  readonly #options: ChecklistOptions;
  readonly #items: ChecklistItem[];
  readonly #ticks = new Map<string, ChecklistTick>();
  /** What each automatic item's expression was last time, to tick it when it turns true. */
  readonly #seen = new Map<string, boolean>();
  #unsubscribe: (() => void) | undefined;
  #complete: boolean | undefined;

  constructor(options: ChecklistOptions) {
    this.#options = options;
    this.#items = options.config.sections.flatMap((section) => section.items);
    const { ticks, id } = options;
    const known = new Set(this.#items.map((item) => item.id));
    const gone: string[] = [];
    for (const tick of ticks.load(id)) {
      if (known.has(tick.item)) this.#ticks.set(tick.item, tick);
      else gone.push(tick.item);
    }
    // Items whose id left the file lose their ticks.
    ticks.remove(id, gone);
    if (this.#items.some((item) => item.until !== undefined)) {
      this.#unsubscribe = options.ctx.store.subscribe((event) => {
        if (event.type !== 'telemetry' && this.#look()) this.#publish();
      });
    }
  }

  dispose(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
  }

  /** Look at the automatic items and publish the state; call once the entity exists. */
  publish(): void {
    this.#look();
    this.#publish();
  }

  state(): ChecklistState {
    const required = this.#items.filter((item) => !item.optional);
    const done = required.filter((item) => this.#ticks.has(item.id)).length;
    return {
      items: this.#items.map((item) => {
        const tick = this.#ticks.get(item.id);
        if (!tick) return { id: item.id, done: false };
        return {
          id: item.id,
          done: true,
          at: tick.at,
          ...(tick.by === undefined ? {} : { by: tick.by }),
          ...(tick.automatic ? { automatic: true } : {}),
        };
      }),
      done,
      total: required.length,
      complete:
        required.length > 0
          ? done === required.length
          : this.#items.every((item) => this.#ticks.has(item.id)),
    };
  }

  check(item: string, by: string | undefined): CommandResult {
    const missing = this.#missing(item);
    if (missing) return missing;
    // Two panels, or a second tap: the first tick stays.
    if (this.#ticks.has(item)) return { ok: true };
    this.#tick({ item, at: Date.now(), ...(by === undefined ? {} : { by: by.slice(0, 200) }) });
    this.#log(`"${this.#title(item)}" ticked off${by ? ` by ${by}` : ''}`);
    this.#publish();
    return { ok: true };
  }

  uncheck(item: string, by: string | undefined): CommandResult {
    const missing = this.#missing(item);
    if (missing) return missing;
    if (!this.#ticks.delete(item)) return { ok: true };
    this.#options.ticks.remove(this.#options.id, [item]);
    this.#log(`"${this.#title(item)}" unticked${by ? ` by ${by}` : ''}`);
    this.#publish();
    return { ok: true };
  }

  reset(by: string | undefined): CommandResult {
    this.#ticks.clear();
    this.#seen.clear();
    this.#options.ticks.remove(this.#options.id);
    this.#log(`reset${by ? ` by ${by}` : ''}`);
    this.publish();
    return { ok: true };
  }

  #missing(item: string): CommandResult | undefined {
    if (this.#items.some((i) => i.id === item)) return undefined;
    return {
      ok: false,
      error: { code: 'invalid_params', message: `This checklist has no item "${item}"` },
    };
  }

  #title(item: string): string {
    return this.#items.find((i) => i.id === item)?.title ?? item;
  }

  #tick(tick: ChecklistTick): void {
    this.#ticks.set(tick.item, tick);
    this.#options.ticks.set(this.#options.id, tick);
  }

  /** Tick automatic items whose expression turned true; true when something was ticked. */
  #look(): boolean {
    let changed = false;
    for (const item of this.#items) {
      if (item.until === undefined) continue;
      const now = Boolean(template(this.#options.ctx, item.until));
      const was = this.#seen.get(item.id) ?? false;
      this.#seen.set(item.id, now);
      if (!now || was || this.#ticks.has(item.id)) continue;
      this.#tick({ item: item.id, at: Date.now(), automatic: true });
      this.#log(`"${item.title}" ticked off by itself`);
      changed = true;
    }
    return changed;
  }

  #publish(): void {
    const state = this.state();
    if (state.complete && this.#complete === false) this.#log('complete');
    this.#complete = state.complete;
    this.#options.publish(state);
  }

  #log(message: string): void {
    this.#options.ctx.log.info(`${this.#options.key}: ${message}`);
  }
}
