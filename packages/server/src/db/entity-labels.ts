/**
 * Friendly names of entities, and rooms or zones that override their device's, set under
 * Admin › Entities. Stored by device id and entity key, so they survive a device being renamed,
 * going offline or the config being imported into another server.
 */
import { and, eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { SEGMENT_PATTERN, type EntityLabel, type NamedRef } from '@enlighten/core';
import { devices, entityLabels } from './schema.ts';
import { LabelError, MAX_NAME_LENGTH, type Db, type Placement, type RoomStore } from './rooms.ts';

export { LabelError, MAX_NAME_LENGTH } from './rooms.ts';

/** A stored label, by device and entity key, with the ids of its own room and zone. */
export interface StoredLabel {
  deviceId: string;
  key: string;
  name?: string;
  room?: string;
  zone?: string;
}

/** A change to one entity's label: `null` clears a part, a missing part stays as it is. */
export interface LabelPatch {
  name?: string | null;
  room?: string | null;
  zone?: string | null;
}

/** The key of an entity in a label lookup. */
export const labelKey = (deviceId: string, key: string) => `${deviceId}/${key}`;

/** The name, room and zone to show for an entity, by device id and key. */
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
        ...(row.zoneId ? { zone: row.zoneId } : {}),
      }));
  }

  /**
   * Set or clear one entity's friendly name, room and zone. A zone implies its room; a room
   * alone drops a zone of another room. The entity needn't be reported now.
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
    const place: Placement = this.#rooms.resolvePlacement(
      {
        ...(before?.room ? { room: before.room } : {}),
        ...(before?.zone ? { zone: before.zone } : {}),
      },
      {
        ...(patch.room !== undefined ? { room: patch.room } : {}),
        ...(patch.zone !== undefined ? { zone: patch.zone } : {}),
      },
    );
    const where = and(eq(entityLabels.deviceId, deviceId), eq(entityLabels.entityKey, key));
    if (!name && !place.room) {
      this.#db.delete(entityLabels).where(where).run();
    } else {
      const values = { name: name ?? null, roomId: place.room ?? null, zoneId: place.zone ?? null };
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
      ...(place.room ? { room: place.room } : {}),
      ...(place.zone ? { zone: place.zone } : {}),
    };
  }

  /**
   * How every entity is labelled, for the state store: its friendly name, and its own room and
   * zone or else its device's. `others` places entities of devices that aren't stored (the
   * server's own scripts and checklists), by {@link labelKey}.
   */
  lookup(others: ReadonlyMap<string, Placement> = new Map()): LabelLookup {
    const roomNames = new Map(this.#rooms.list().map((r): [string, NamedRef] => [r.id, r]));
    const zoneNames = new Map(this.#rooms.listZones().map((z): [string, NamedRef] => [z.id, z]));
    const labels = new Map(this.list().map((l) => [labelKey(l.deviceId, l.key), l]));
    const placements = this.#rooms.devicePlacements();
    const named = (place: Placement | undefined) => {
      const room = place?.room ? roomNames.get(place.room) : undefined;
      const zone = room && place?.zone ? zoneNames.get(place.zone) : undefined;
      return {
        ...(room ? { room: { id: room.id, name: room.name } } : {}),
        ...(zone ? { zone: { id: zone.id, name: zone.name } } : {}),
      };
    };
    return (deviceId, key) => {
      const id = labelKey(deviceId, key);
      const label = labels.get(id);
      const own = label?.room ? label : undefined;
      const place = named(own ?? others.get(id) ?? placements.get(deviceId));
      if (!label?.name && !place.room) return undefined;
      return { ...(label?.name ? { name: label.name } : {}), ...place };
    };
  }

  // --- export / import --------------------------------------------------------------------

  /** Insert labels for devices the import has, inside its transaction, after the rooms. */
  restore(tx: Db, labels: StoredLabel[], deviceIds: ReadonlySet<string>): void {
    const roomIds = new Set(this.#rooms.list(tx).map((r) => r.id));
    const zoneRooms = new Map(this.#rooms.listZones(tx).map((z) => [z.id, z.room]));
    for (const label of labels) {
      if (!deviceIds.has(label.deviceId)) continue;
      const zone = label.zone && zoneRooms.has(label.zone) ? label.zone : null;
      const room = zone
        ? zoneRooms.get(zone)!
        : label.room && roomIds.has(label.room)
          ? label.room
          : null;
      if (!label.name && !room) continue;
      tx.insert(entityLabels)
        .values({
          deviceId: label.deviceId,
          entityKey: label.key,
          name: label.name ?? null,
          roomId: room,
          zoneId: zone,
        })
        .onConflictDoNothing()
        .run();
    }
  }
}
