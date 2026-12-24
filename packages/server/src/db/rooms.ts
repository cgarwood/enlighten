/**
 * Rooms, the zones inside them, and which room and zone each device is in, set under
 * Admin › Rooms and Admin › Devices. As in Home Assistant's areas, rooms organise; they don't
 * limit what may control what. An entity is in its device's room unless it sets its own (see
 * entity-labels.ts).
 */
import { randomBytes } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { slugify, type Room, type Zone } from '@enlighten/core';
import { devices, entityLabels, panels, rooms, zones } from './schema.ts';

export class LabelError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const MAX_NAME_LENGTH = 200;
/** Quick actions one room may offer on the overview. */
export const MAX_QUICK_ACTIONS = 12;

/** A room with what the overview offers for it. */
export interface RoomRecord extends Room {
  /** Entity ids, in order: scripts, scenes or anything with a button-like action. */
  quickActions: string[];
}

/** Where a device is: a room, and optionally a zone of it. */
export interface Placement {
  room?: string;
  zone?: string;
}

/** A change to a device's place: `null` clears; a zone alone implies its room. */
export interface PlacementPatch {
  room?: string | null;
  zone?: string | null;
}

/** A short random id that is also a valid id segment. */
function newZoneId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(randomBytes(8), (byte) => alphabet[byte % alphabet.length]).join('');
}

export type Db = Pick<BetterSQLite3Database, 'select' | 'insert' | 'update' | 'delete'>;

export class RoomStore {
  readonly #db: BetterSQLite3Database;

  constructor(db: BetterSQLite3Database) {
    this.#db = db;
  }

  // --- rooms ------------------------------------------------------------------------------

  list(db: Db = this.#db): RoomRecord[] {
    return db
      .select({ id: rooms.id, name: rooms.name, quickActions: rooms.quickActions })
      .from(rooms)
      .orderBy(asc(rooms.position), asc(rooms.name))
      .all();
  }

  get(id: string): RoomRecord | undefined {
    return this.list().find((r) => r.id === id);
  }

  /** Make a room. Its id is the slug of its name, made unique, and stays when it is renamed. */
  create(name: string): RoomRecord {
    const clean = this.#roomName(name);
    const taken = new Set(this.list().map((r) => r.id));
    const base = slugify(clean);
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    const position = taken.size;
    this.#db.insert(rooms).values({ id, name: clean, position, quickActions: [] }).run();
    return { id, name: clean, quickActions: [] };
  }

  update(id: string, patch: { name?: string; quickActions?: string[] }): RoomRecord {
    const room = this.#room(id);
    const name = patch.name === undefined ? room.name : this.#roomName(patch.name, id);
    let quickActions = room.quickActions;
    if (patch.quickActions !== undefined) {
      quickActions = [...new Set(patch.quickActions)];
      if (quickActions.length > MAX_QUICK_ACTIONS) {
        throw new LabelError(400, `A room has at most ${MAX_QUICK_ACTIONS} quick actions`);
      }
    }
    this.#db.update(rooms).set({ name, quickActions }).where(eq(rooms.id, id)).run();
    return { id, name, quickActions };
  }

  /**
   * Remove a room and its zones. Its devices, entities and panels are in no room afterwards;
   * entity names stay.
   */
  remove(id: string): void {
    this.#room(id);
    this.#db.transaction((tx) => {
      tx.delete(rooms).where(eq(rooms.id, id)).run();
      this.#pruneLabels(tx);
      this.#renumberRooms(tx);
    });
  }

  /** Put the rooms in this order. Rooms left out keep their order, after these. */
  reorder(ids: string[]): RoomRecord[] {
    const current = this.list();
    const known = new Set(current.map((r) => r.id));
    const unknown = ids.find((id) => !known.has(id));
    if (unknown !== undefined) throw new LabelError(404, `No room "${unknown}"`);
    const order = [...new Set(ids), ...current.map((r) => r.id).filter((id) => !ids.includes(id))];
    this.#db.transaction((tx) => {
      order.forEach((id, position) => {
        tx.update(rooms).set({ position }).where(eq(rooms.id, id)).run();
      });
    });
    return this.list();
  }

  // --- zones ------------------------------------------------------------------------------

  /** Every zone, room by room in the rooms' order, each room's in its own order. */
  listZones(db: Db = this.#db): Zone[] {
    const roomOrder = new Map(this.list(db).map((r, i) => [r.id, i]));
    return db
      .select({ id: zones.id, name: zones.name, room: zones.roomId })
      .from(zones)
      .orderBy(asc(zones.position), asc(zones.name))
      .all()
      .sort((a, b) => (roomOrder.get(a.room) ?? 0) - (roomOrder.get(b.room) ?? 0));
  }

  createZone(roomId: string, name: string): Zone {
    this.#room(roomId);
    const clean = this.#zoneName(roomId, name);
    let id = newZoneId();
    const ids = new Set(this.listZones().map((z) => z.id));
    while (ids.has(id)) id = newZoneId();
    const position = this.listZones().filter((z) => z.room === roomId).length;
    this.#db.insert(zones).values({ id, roomId, name: clean, position }).run();
    return { id, name: clean, room: roomId };
  }

  renameZone(id: string, name: string): Zone {
    const zone = this.#zone(id);
    const clean = this.#zoneName(zone.room, name, id);
    this.#db.update(zones).set({ name: clean }).where(eq(zones.id, id)).run();
    return { ...zone, name: clean };
  }

  /** Remove a zone; what was in it stays in its room. */
  removeZone(id: string): void {
    const zone = this.#zone(id);
    this.#db.transaction((tx) => {
      tx.delete(zones).where(eq(zones.id, id)).run();
      this.#pruneLabels(tx);
      this.#renumberZones(tx, zone.room);
    });
  }

  /** Put a room's zones in this order. Zones left out keep their order, after these. */
  reorderZones(roomId: string, ids: string[]): Zone[] {
    this.#room(roomId);
    const current = this.listZones().filter((z) => z.room === roomId);
    const known = new Set(current.map((z) => z.id));
    const unknown = ids.find((id) => !known.has(id));
    if (unknown !== undefined) throw new LabelError(404, `No zone "${unknown}" in this room`);
    const order = [...new Set(ids), ...current.map((z) => z.id).filter((id) => !ids.includes(id))];
    this.#db.transaction((tx) => {
      order.forEach((id, position) => {
        tx.update(zones).set({ position }).where(eq(zones.id, id)).run();
      });
    });
    return this.listZones().filter((z) => z.room === roomId);
  }

  // --- placing devices and panels ---------------------------------------------------------

  /** Each device's room and zone, by device id; devices in no room are left out. */
  devicePlacements(db: Db = this.#db): Map<string, Placement> {
    const out = new Map<string, Placement>();
    for (const row of db
      .select({ id: devices.id, room: devices.roomId, zone: devices.zoneId })
      .from(devices)
      .all()) {
      if (!row.room) continue;
      out.set(row.id, { room: row.room, ...(row.zone ? { zone: row.zone } : {}) });
    }
    return out;
  }

  /** Check a change of place against the stored rooms and zones, and work out the result. */
  resolvePlacement(before: Placement, patch: PlacementPatch): Placement {
    let room = before.room;
    let zone = before.zone;
    if (patch.room !== undefined) {
      if (patch.room !== null) this.#room(patch.room);
      room = patch.room ?? undefined;
      // A zone of another room doesn't come along.
      if (patch.zone === undefined && zone && this.#zone(zone).room !== room) zone = undefined;
    }
    if (patch.zone !== undefined) {
      if (patch.zone === null) zone = undefined;
      else {
        const found = this.#zone(patch.zone);
        if (patch.room !== undefined && patch.room !== null && patch.room !== found.room) {
          throw new LabelError(400, `Zone "${found.name}" isn't in room "${patch.room}"`);
        }
        zone = found.id;
        room = found.room;
      }
    }
    if (!room) zone = undefined;
    return { ...(room ? { room } : {}), ...(zone ? { zone } : {}) };
  }

  placeDevice(deviceId: string, patch: PlacementPatch): Placement {
    const row = this.#db.select().from(devices).where(eq(devices.id, deviceId)).get();
    if (!row) throw new LabelError(404, `No device "${deviceId}"`);
    const before: Placement = {
      ...(row.roomId ? { room: row.roomId } : {}),
      ...(row.zoneId ? { zone: row.zoneId } : {}),
    };
    const next = this.resolvePlacement(before, patch);
    this.#db
      .update(devices)
      .set({ roomId: next.room ?? null, zoneId: next.zone ?? null })
      .where(eq(devices.id, deviceId))
      .run();
    return next;
  }

  /** Set or clear a panel's home room. */
  placePanel(panelId: string, room: string | null): void {
    if (room !== null) this.#room(room);
    const changes = this.#db
      .update(panels)
      .set({ roomId: room })
      .where(eq(panels.id, panelId))
      .run().changes;
    if (!changes) throw new LabelError(404, 'No such panel');
  }

  // --- export / import --------------------------------------------------------------------

  /** Replace every room and zone, inside the import's transaction. Devices' places go too. */
  replaceAll(tx: Db, data: { rooms: RoomRecord[]; zones: Zone[] }): void {
    tx.update(devices).set({ roomId: null, zoneId: null }).run();
    tx.update(panels).set({ roomId: null }).run();
    tx.delete(entityLabels).run();
    tx.delete(zones).run();
    tx.delete(rooms).run();
    data.rooms.forEach((room, position) => {
      tx.insert(rooms)
        .values({ id: room.id, name: room.name, position, quickActions: room.quickActions })
        .run();
    });
    const positions = new Map<string, number>();
    for (const zone of data.zones) {
      const position = positions.get(zone.room) ?? 0;
      positions.set(zone.room, position + 1);
      tx.insert(zones).values({ id: zone.id, roomId: zone.room, name: zone.name, position }).run();
    }
  }

  // --- internals --------------------------------------------------------------------------

  #room(id: string): RoomRecord {
    const room = this.get(id);
    if (!room) throw new LabelError(404, `No room "${id}"`);
    return room;
  }

  #zone(id: string): Zone {
    const zone = this.listZones().find((z) => z.id === id);
    if (!zone) throw new LabelError(404, `No zone "${id}"`);
    return zone;
  }

  #roomName(name: string, exceptId?: string): string {
    const clean = this.#cleanName(name, 'room');
    const taken = this.list().some(
      (r) => r.id !== exceptId && r.name.toLowerCase() === clean.toLowerCase(),
    );
    if (taken) throw new LabelError(409, `There is already a room called "${clean}"`);
    return clean;
  }

  #zoneName(roomId: string, name: string, exceptId?: string): string {
    const clean = this.#cleanName(name, 'zone');
    const taken = this.listZones().some(
      (z) => z.room === roomId && z.id !== exceptId && z.name.toLowerCase() === clean.toLowerCase(),
    );
    if (taken) throw new LabelError(409, `This room already has a zone called "${clean}"`);
    return clean;
  }

  #cleanName(name: string, what: 'room' | 'zone'): string {
    const clean = name.trim();
    if (!clean) throw new LabelError(400, `Give the ${what} a name`);
    if (clean.length > MAX_NAME_LENGTH) {
      throw new LabelError(400, `A name has at most ${MAX_NAME_LENGTH} characters`);
    }
    return clean;
  }

  /** Rows that only placed an entity somewhere now gone say nothing. */
  #pruneLabels(tx: Db): void {
    tx.delete(entityLabels)
      .where(
        and(isNull(entityLabels.name), isNull(entityLabels.roomId), isNull(entityLabels.zoneId)),
      )
      .run();
  }

  #renumberRooms(tx: Db): void {
    this.list(tx).forEach((room, position) => {
      tx.update(rooms).set({ position }).where(eq(rooms.id, room.id)).run();
    });
  }

  #renumberZones(tx: Db, roomId: string): void {
    this.listZones(tx)
      .filter((z) => z.room === roomId)
      .forEach((zone, position) => {
        tx.update(zones).set({ position }).where(eq(zones.id, zone.id)).run();
      });
  }
}
