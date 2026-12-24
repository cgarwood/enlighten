/**
 * Friendly names and zones (rooms) of entities, set under Admin › Entities. Stored by device id
 * and entity key, so they survive a device being renamed, going offline or the config being
 * imported into another room.
 */
import { randomBytes } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { SEGMENT_PATTERN, type EntityLabel, type Zone } from '@enlighten/core';
import { devices, entityLabels, zones } from './schema.ts';

export class LabelError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** A stored label, by device and entity key, with its zone's id. */
export interface StoredLabel {
  deviceId: string;
  key: string;
  name?: string;
  zone?: string;
}

/** A change to one entity's label: `null` clears a part, a missing part stays as it is. */
export interface LabelPatch {
  name?: string | null;
  zone?: string | null;
}

/** The key of an entity in {@link EntityLabelStore.overlay}. */
export const labelKey = (deviceId: string, key: string) => `${deviceId}/${key}`;

export const MAX_NAME_LENGTH = 200;

/** A short random id that is also a valid id segment. */
function newZoneId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(randomBytes(8), (byte) => alphabet[byte % alphabet.length]).join('');
}

type Db = Pick<BetterSQLite3Database, 'select' | 'insert' | 'update' | 'delete'>;

export class EntityLabelStore {
  readonly #db: BetterSQLite3Database;

  constructor(db: BetterSQLite3Database) {
    this.#db = db;
  }

  // --- zones ------------------------------------------------------------------------------

  listZones(db: Db = this.#db): Zone[] {
    return db
      .select({ id: zones.id, name: zones.name })
      .from(zones)
      .orderBy(asc(zones.position), asc(zones.name))
      .all();
  }

  createZone(name: string): Zone {
    const clean = this.#zoneName(name);
    let id = newZoneId();
    while (this.listZones().some((z) => z.id === id)) id = newZoneId();
    const position = this.listZones().length;
    this.#db.insert(zones).values({ id, name: clean, position }).run();
    return { id, name: clean };
  }

  renameZone(id: string, name: string): Zone {
    this.#zone(id);
    const clean = this.#zoneName(name, id);
    this.#db.update(zones).set({ name: clean }).where(eq(zones.id, id)).run();
    return { id, name: clean };
  }

  /** Remove a zone; its entities keep their names and are in no zone. */
  deleteZone(id: string): void {
    this.#zone(id);
    this.#db.transaction((tx) => {
      tx.delete(zones).where(eq(zones.id, id)).run();
      // Rows that only put an entity in that zone now say nothing.
      tx.delete(entityLabels)
        .where(and(isNull(entityLabels.name), isNull(entityLabels.zoneId)))
        .run();
      this.#renumber(tx);
    });
  }

  /** Put the zones in this order. Zones left out keep their order, after these. */
  reorderZones(ids: string[]): Zone[] {
    const current = this.listZones();
    const known = new Set(current.map((z) => z.id));
    const unknown = ids.find((id) => !known.has(id));
    if (unknown !== undefined) throw new LabelError(404, `No zone "${unknown}"`);
    const order = [...new Set(ids), ...current.map((z) => z.id).filter((id) => !ids.includes(id))];
    this.#db.transaction((tx) => {
      order.forEach((id, position) => {
        tx.update(zones).set({ position }).where(eq(zones.id, id)).run();
      });
    });
    return this.listZones();
  }

  // --- labels -----------------------------------------------------------------------------

  list(db: Db = this.#db): StoredLabel[] {
    return db
      .select()
      .from(entityLabels)
      .all()
      .map((row) => ({
        deviceId: row.deviceId,
        key: row.entityKey,
        ...(row.name ? { name: row.name } : {}),
        ...(row.zoneId ? { zone: row.zoneId } : {}),
      }));
  }

  /** Set or clear one entity's friendly name and zone. The entity needn't be reported now. */
  set(deviceId: string, key: string, patch: LabelPatch): StoredLabel {
    if (!this.#db.select().from(devices).where(eq(devices.id, deviceId)).get()) {
      throw new LabelError(404, `No device "${deviceId}"`);
    }
    if (!SEGMENT_PATTERN.test(key)) throw new LabelError(400, `"${key}" is not an entity key`);
    const before = this.list().find((l) => l.deviceId === deviceId && l.key === key);
    let name = before?.name;
    let zone = before?.zone;
    if (patch.name !== undefined) {
      const trimmed = patch.name?.trim() ?? '';
      if (trimmed.length > MAX_NAME_LENGTH) {
        throw new LabelError(400, `A name has at most ${MAX_NAME_LENGTH} characters`);
      }
      name = trimmed || undefined;
    }
    if (patch.zone !== undefined) {
      if (patch.zone !== null) this.#zone(patch.zone);
      zone = patch.zone ?? undefined;
    }
    const where = and(eq(entityLabels.deviceId, deviceId), eq(entityLabels.entityKey, key));
    if (!name && !zone) {
      this.#db.delete(entityLabels).where(where).run();
    } else {
      const values = { name: name ?? null, zoneId: zone ?? null };
      this.#db
        .insert(entityLabels)
        .values({ deviceId, entityKey: key, ...values })
        .onConflictDoUpdate({
          target: [entityLabels.deviceId, entityLabels.entityKey],
          set: values,
        })
        .run();
    }
    return { deviceId, key, ...(name ? { name } : {}), ...(zone ? { zone } : {}) };
  }

  /** Every label with its zone filled in, by {@link labelKey}, for the state store. */
  overlay(): Map<string, EntityLabel> {
    const byId = new Map(this.listZones().map((z) => [z.id, z]));
    const out = new Map<string, EntityLabel>();
    for (const label of this.list()) {
      const zone = label.zone ? byId.get(label.zone) : undefined;
      out.set(labelKey(label.deviceId, label.key), {
        ...(label.name ? { name: label.name } : {}),
        ...(zone ? { zone } : {}),
      });
    }
    return out;
  }

  // --- export / import --------------------------------------------------------------------

  /**
   * Replace every zone and label, inside the import's transaction. Labels of devices the
   * import doesn't have are skipped.
   */
  replaceAll(
    tx: Db,
    data: { zones: Zone[]; labels: StoredLabel[] },
    deviceIds: ReadonlySet<string>,
  ): void {
    tx.delete(entityLabels).run();
    tx.delete(zones).run();
    data.zones.forEach((zone, position) => {
      tx.insert(zones).values({ id: zone.id, name: zone.name, position }).run();
    });
    this.restore(tx, data.labels, deviceIds);
  }

  /** Insert labels saved before the import removed every device, for devices it kept. */
  restore(tx: Db, labels: StoredLabel[], deviceIds: ReadonlySet<string>): void {
    const zoneIds = new Set(this.listZones(tx).map((z) => z.id));
    for (const label of labels) {
      if (!deviceIds.has(label.deviceId)) continue;
      const zone = label.zone && zoneIds.has(label.zone) ? label.zone : null;
      if (!label.name && !zone) continue;
      tx.insert(entityLabels)
        .values({
          deviceId: label.deviceId,
          entityKey: label.key,
          name: label.name ?? null,
          zoneId: zone,
        })
        .onConflictDoNothing()
        .run();
    }
  }

  // --- internals --------------------------------------------------------------------------

  #zone(id: string): Zone {
    const zone = this.listZones().find((z) => z.id === id);
    if (!zone) throw new LabelError(404, `No zone "${id}"`);
    return zone;
  }

  #zoneName(name: string, exceptId?: string): string {
    const clean = name.trim();
    if (!clean) throw new LabelError(400, 'Give the zone a name');
    if (clean.length > MAX_NAME_LENGTH) {
      throw new LabelError(400, `A name has at most ${MAX_NAME_LENGTH} characters`);
    }
    const taken = this.listZones().some(
      (z) => z.id !== exceptId && z.name.toLowerCase() === clean.toLowerCase(),
    );
    if (taken) throw new LabelError(409, `There is already a zone called "${clean}"`);
    return clean;
  }

  #renumber(tx: Db): void {
    this.listZones(tx).forEach((zone, position) => {
      tx.update(zones).set({ position }).where(eq(zones.id, zone.id)).run();
    });
  }
}
