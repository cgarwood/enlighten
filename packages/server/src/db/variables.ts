/**
 * Where Enlighten's own variables live: their definitions and current values, in the database,
 * so a restart keeps both. Checking values and rules is the variable service's job
 * (automation/variables.ts); this only reads and writes rows.
 */
import { asc, eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import {
  VariableDefinitionSchema,
  type VariableDefinition,
  type VariableValue,
} from '@enlighten/core';
import { variables } from './schema.ts';

/** One stored variable. */
export interface StoredVariable {
  definition: VariableDefinition;
  formerIds: string[];
  value: VariableValue;
  changedAt?: number;
  changedBy?: string;
}

type Db = Pick<BetterSQLite3Database, 'select' | 'insert' | 'update' | 'delete'>;
type Row = typeof variables.$inferSelect;

const BASE_KEYS = new Set(['id', 'name', 'notes', 'change', 'panels', 'initial', 'type']);

/** A definition's columns: the type's own fields go in `settings`. */
function columns(def: VariableDefinition) {
  const settings = Object.fromEntries(
    Object.entries(def).filter(([key, value]) => !BASE_KEYS.has(key) && value !== undefined),
  );
  return {
    name: def.name,
    type: def.type,
    settings,
    change: def.change,
    panels: def.panels ?? [],
    initial: def.initial ?? null,
    notes: def.notes ?? null,
  };
}

/** A row back to a definition; undefined if it no longer reads as one (a hand-edited row). */
function definitionOf(row: Row): VariableDefinition | undefined {
  const parsed = VariableDefinitionSchema.safeParse({
    ...row.settings,
    id: row.id,
    name: row.name,
    type: row.type,
    change: row.change,
    ...(row.panels.length > 0 ? { panels: row.panels } : {}),
    ...(row.initial !== null ? { initial: row.initial } : {}),
    ...(row.notes !== null ? { notes: row.notes } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}

function stored(row: Row): StoredVariable | undefined {
  const definition = definitionOf(row);
  if (!definition) return undefined;
  return {
    definition,
    formerIds: row.formerIds,
    value: row.value ?? null,
    ...(row.changedAt !== null ? { changedAt: row.changedAt } : {}),
    ...(row.changedBy !== null ? { changedBy: row.changedBy } : {}),
  };
}

export class VariableStore {
  readonly #db: BetterSQLite3Database;

  constructor(db: BetterSQLite3Database) {
    this.#db = db;
  }

  /** Every variable, in the admin's order. Rows that no longer read are skipped. */
  list(db: Db = this.#db): StoredVariable[] {
    return db
      .select()
      .from(variables)
      .orderBy(asc(variables.position), asc(variables.createdAt))
      .all()
      .flatMap((row) => stored(row) ?? []);
  }

  create(definition: VariableDefinition, value: VariableValue): void {
    const now = Date.now();
    this.#db.transaction((tx) => {
      this.#takeIds(tx, definition.id, [definition.id]);
      const position = tx.select().from(variables).all().length;
      tx.insert(variables)
        .values({
          id: definition.id,
          formerIds: [],
          ...columns(definition),
          position,
          value,
          changedAt: null,
          changedBy: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    });
  }

  /**
   * Replace a definition, under a new id if it changed (the old one is remembered, so references
   * by it keep working), with the value to keep.
   */
  update(id: string, definition: VariableDefinition, value: VariableValue): void {
    this.#db.transaction((tx) => {
      const row = tx.select().from(variables).where(eq(variables.id, id)).get();
      if (!row) return;
      const renamed = definition.id !== id;
      const formerIds = renamed
        ? [...row.formerIds.filter((f) => f !== id && f !== definition.id), id]
        : row.formerIds;
      if (renamed) this.#takeIds(tx, id, [id, definition.id]);
      tx.update(variables)
        .set({
          id: definition.id,
          formerIds,
          ...columns(definition),
          value,
          updatedAt: Date.now(),
        })
        .where(eq(variables.id, id))
        .run();
    });
  }

  setValue(id: string, value: VariableValue, at: number, by: string | undefined): void {
    this.#db
      .update(variables)
      .set({ value, changedAt: at, changedBy: by ?? null })
      .where(eq(variables.id, id))
      .run();
  }

  delete(id: string): boolean {
    return this.#db.transaction((tx) => {
      const removed = tx.delete(variables).where(eq(variables.id, id)).run().changes > 0;
      this.#renumber(tx);
      return removed;
    });
  }

  /** Put the variables in this order; those left out follow, in their order. */
  reorder(ids: string[]): void {
    const current = this.list().map((v) => v.definition.id);
    const order = [...new Set(ids.filter((id) => current.includes(id)))];
    for (const id of current) if (!order.includes(id)) order.push(id);
    this.#db.transaction((tx) => {
      order.forEach((id, position) => {
        tx.update(variables).set({ position }).where(eq(variables.id, id)).run();
      });
    });
  }

  /** Replace every variable, inside the import's transaction. */
  replaceAll(tx: Db, list: StoredVariable[]): void {
    tx.delete(variables).run();
    const now = Date.now();
    list.forEach((v, position) => {
      tx.insert(variables)
        .values({
          id: v.definition.id,
          formerIds: v.formerIds,
          ...columns(v.definition),
          position,
          value: v.value,
          changedAt: v.changedAt ?? null,
          changedBy: v.changedBy ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    });
  }

  /** An id means the variable that took it last: others no longer answer to it. */
  #takeIds(tx: Db, ownId: string, ids: string[]): void {
    for (const row of tx.select().from(variables).all()) {
      const kept = row.formerIds.filter((f) => !ids.includes(f));
      if (row.id === ownId || kept.length === row.formerIds.length) continue;
      tx.update(variables).set({ formerIds: kept }).where(eq(variables.id, row.id)).run();
    }
  }

  #renumber(tx: Db): void {
    tx.select()
      .from(variables)
      .orderBy(asc(variables.position), asc(variables.createdAt))
      .all()
      .forEach((row, position) => {
        tx.update(variables).set({ position }).where(eq(variables.id, row.id)).run();
      });
  }
}
