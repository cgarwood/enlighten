/**
 * Friendly names of entities, and rooms that override their device's, set under
 * Admin › Entities. Stored by device id and entity key, so they survive a device being renamed,
 * going offline or the config being imported into another server.
 */
import { and, eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { SEGMENT_PATTERN, type EntityLabel, type NamedRef } from '@enlighten/core';
import { devices, entityLabels } from './schema.ts';
import { LabelError, MAX_NAME_LENGTH, type Db, type RoomStore } from './rooms.ts';

export { LabelError, MAX_NAME_LENGTH } from './rooms.ts';

/** A stored label, by device and entity key, with the id of its own room. */
export interface StoredLabel {
  deviceId: string;
  key: string;
  name?: string;
  room?: string;
}

/** A change to one entity's label: `null` clears a part, a missing part stays as it is. */
export interface LabelPatch {
  name?: string | null;
  room?: string | null;
}

/** The key of an entity in a label lookup. */
export const labelKey = (deviceId: string, key: string) => `${deviceId}/${key}`;

/** The name and room to show for an entity, by device id and key. */
export type LabelLookup = (deviceId: string, key: string) => EntityLabel | undefined;

export class EntityLabelStore {
  readonly #db: BetterSQLite3Database;
  readonly #rooms: RoomStore;

  constructor(db: BetterSQLite3Database, rooms: RoomStore) {
    this.#db = db;
    this.#rooms = rooms;
  }

  list(db: Db = this.#db): StoredLabel[] {
    return db
      .select()
      .from(entityLabels)
      .all()
      .map((row) => ({
        deviceId: row.deviceId,
        key: row.entityKey,
        ...(row.name ? { name: row.name } : {}),
        ...(row.roomId ? { room: row.roomId } : {}),
      }));
  }

  /**
   * Set or clear one entity's friendly name and room. The entity needn't be reported now.
   */
  set(deviceId: string, key: string, patch: LabelPatch): StoredLabel {
    if (!this.#db.select().from(devices).where(eq(devices.id, deviceId)).get()) {
      throw new LabelError(404, `No device "${deviceId}"`);
    }
    if (!SEGMENT_PATTERN.test(key)) throw new LabelError(400, `"${key}" is not an entity key`);
    const before = this.list().find((l) => l.deviceId === deviceId && l.key === key);
    let name = before?.name;
    if (patch.name !== undefined) {
      const trimmed = patch.name?.trim() ?? '';
      if (trimmed.length > MAX_NAME_LENGTH) {
        throw new LabelError(400, `A name has at most ${MAX_NAME_LENGTH} characters`);
      }
      name = trimmed || undefined;
    }
    let room = before?.room;
    if (patch.room !== undefined) {
      if (patch.room !== null) this.#rooms.check(patch.room);
      room = patch.room ?? undefined;
    }
    const where = and(eq(entityLabels.deviceId, deviceId), eq(entityLabels.entityKey, key));
    if (!name && !room) {
      this.#db.delete(entityLabels).where(where).run();
    } else {
      const values = { name: name ?? null, roomId: room ?? null };
      this.#db
        .insert(entityLabels)
        .values({ deviceId, entityKey: key, ...values })
        .onConflictDoUpdate({
          target: [entityLabels.deviceId, entityLabels.entityKey],
          set: values,
        })
        .run();
    }
    return {
      deviceId,
      key,
      ...(name ? { name } : {}),
      ...(room ? { room } : {}),
    };
  }

  /**
   * How every entity is labelled, for the state store: its friendly name, and its own room
   * or else its device's. `others` gives the rooms of entities of devices that aren't stored (the
   * server's own scripts and checklists), by {@link labelKey}.
   */
  lookup(others: ReadonlyMap<string, string> = new Map()): LabelLookup {
    const roomNames = new Map(this.#rooms.list().map((r): [string, NamedRef] => [r.id, r]));
    const labels = new Map(this.list().map((l) => [labelKey(l.deviceId, l.key), l]));
    const placements = this.#rooms.devicePlacements();
    return (deviceId, key) => {
      const id = labelKey(deviceId, key);
      const label = labels.get(id);
      const room = roomNames.get(label?.room ?? others.get(id) ?? placements.get(deviceId) ?? '');
      if (!label?.name && !room) return undefined;
      return {
        ...(label?.name ? { name: label.name } : {}),
        ...(room ? { room: { id: room.id, name: room.name } } : {}),
      };
    };
  }

  // --- export / import --------------------------------------------------------------------

  /** Insert labels for devices the import has, inside its transaction, after the rooms. */
  restore(tx: Db, labels: StoredLabel[], deviceIds: ReadonlySet<string>): void {
    const roomIds = new Set(this.#rooms.list(tx).map((r) => r.id));
    for (const label of labels) {
      if (!deviceIds.has(label.deviceId)) continue;
      const room = label.room && roomIds.has(label.room) ? label.room : null;
      if (!label.name && !room) continue;
      tx.insert(entityLabels)
        .values({
          deviceId: label.deviceId,
          entityKey: label.key,
          name: label.name ?? null,
          roomId: room,
        })
        .onConflictDoNothing()
        .run();
    }
  }
}
