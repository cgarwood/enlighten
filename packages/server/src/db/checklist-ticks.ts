/**
 * Where checklists keep their ticks: in the database, so every panel sees the same list and a
 * restart keeps it. The automation service only needs {@link ChecklistTicks}; tests use
 * {@link memoryTicks}.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { checklistTicks } from './schema.ts';

export interface ChecklistTick {
  item: string;
  at: number;
  /** The panel or person; absent when the server ticked it. */
  by?: string | undefined;
  /** The server ticked it, because the item's `until` held. */
  automatic?: boolean | undefined;
}

export interface ChecklistTicks {
  /** The ticks of one checklist, by its id (`between_services`). */
  load(checklist: string): ChecklistTick[];
  set(checklist: string, tick: ChecklistTick): void;
  /** Remove some items' ticks, or all of the checklist's. */
  remove(checklist: string, items?: string[]): void;
  /** Every checklist that has ticks. */
  checklists(): string[];
}

export class ChecklistTickStore implements ChecklistTicks {
  readonly #db: BetterSQLite3Database;

  constructor(db: BetterSQLite3Database) {
    this.#db = db;
  }

  load(checklist: string): ChecklistTick[] {
    return this.#db
      .select()
      .from(checklistTicks)
      .where(eq(checklistTicks.checklist, checklist))
      .all()
      .map((row) => ({
        item: row.item,
        at: row.at,
        ...(row.by === null ? {} : { by: row.by }),
        ...(row.automatic ? { automatic: true } : {}),
      }));
  }

  set(checklist: string, tick: ChecklistTick): void {
    const values = {
      at: tick.at,
      by: tick.by ?? null,
      automatic: tick.automatic ?? false,
    };
    this.#db
      .insert(checklistTicks)
      .values({ checklist, item: tick.item, ...values })
      .onConflictDoUpdate({ target: [checklistTicks.checklist, checklistTicks.item], set: values })
      .run();
  }

  remove(checklist: string, items?: string[]): void {
    if (items?.length === 0) return;
    this.#db
      .delete(checklistTicks)
      .where(
        items
          ? and(eq(checklistTicks.checklist, checklist), inArray(checklistTicks.item, items))
          : eq(checklistTicks.checklist, checklist),
      )
      .run();
  }

  checklists(): string[] {
    return this.#db
      .selectDistinct({ checklist: checklistTicks.checklist })
      .from(checklistTicks)
      .all()
      .map((row) => row.checklist);
  }
}

/** Ticks kept in memory only, lost on restart. */
export function memoryTicks(): ChecklistTicks {
  const lists = new Map<string, Map<string, ChecklistTick>>();
  return {
    load: (checklist) => [...(lists.get(checklist)?.values() ?? [])].map((t) => ({ ...t })),
    set(checklist, tick) {
      let list = lists.get(checklist);
      if (!list) lists.set(checklist, (list = new Map()));
      list.set(tick.item, { ...tick });
    },
    remove(checklist, items) {
      if (!items) lists.delete(checklist);
      else for (const item of items) lists.get(checklist)?.delete(item);
    },
    checklists: () => [...lists].filter(([, list]) => list.size > 0).map(([id]) => id),
  };
}
