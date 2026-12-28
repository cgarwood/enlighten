/**
 * Rooms, and which room each device is in, set under Admin › Rooms and Admin › Devices. As in Home Assistant's areas, rooms organise; they don't
 * limit what may control what. An entity is in its device's room unless it sets its own (see
 * entity-labels.ts).
 */
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { slugify, type Room } from '@enlighten/core';
import { devices, entityLabels, panels, rooms } from './schema.ts';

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
   * Remove a room. Its devices, entities and panels are in no room afterwards;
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

  // --- placing devices and panels ---------------------------------------------------------

  /** Each device's room, by device id; devices in no room are left out. */
  devicePlacements(db: Db = this.#db): Map<string, string> {
    const rows = db.select({ id: devices.id, room: devices.roomId }).from(devices).all();
    return new Map(rows.flatMap(({ id, room }): [string, string][] => (room ? [[id, room]] : [])));
  }

  /** Throws unless there is such a room. */
  check(id: string): void {
    this.#room(id);
  }

  /** Put a device in a room, or in none. */
  placeDevice(deviceId: string, room: string | null): void {
    if (room !== null) this.#room(room);
    const changes = this.#db
      .update(devices)
      .set({ roomId: room })
      .where(eq(devices.id, deviceId))
      .run().changes;
    if (!changes) throw new LabelError(404, `No device "${deviceId}"`);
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

  /** Replace every room, inside the import's transaction. Devices' places go too. */
  replaceAll(tx: Db, list: RoomRecord[]): void {
    tx.update(devices).set({ roomId: null }).run();
    tx.update(panels).set({ roomId: null }).run();
    tx.delete(entityLabels).run();
    tx.delete(rooms).run();
    list.forEach((room, position) => {
      tx.insert(rooms)
        .values({ id: room.id, name: room.name, position, quickActions: room.quickActions })
        .run();
    });
  }

  // --- internals --------------------------------------------------------------------------

  #room(id: string): RoomRecord {
    const room = this.get(id);
    if (!room) throw new LabelError(404, `No room "${id}"`);
    return room;
  }

  #roomName(name: string, exceptId?: string): string {
    const clean = this.#cleanName(name);
    const taken = this.list().some(
      (r) => r.id !== exceptId && r.name.toLowerCase() === clean.toLowerCase(),
    );
    if (taken) throw new LabelError(409, `There is already a room called "${clean}"`);
    return clean;
  }

  #cleanName(name: string): string {
    const clean = name.trim();
    if (!clean) throw new LabelError(400, 'Give the room a name');
    if (clean.length > MAX_NAME_LENGTH) {
      throw new LabelError(400, `A name has at most ${MAX_NAME_LENGTH} characters`);
    }
    return clean;
  }

  /** Rows that only placed an entity somewhere now gone say nothing. */
  #pruneLabels(tx: Db): void {
    tx.delete(entityLabels)
      .where(and(isNull(entityLabels.name), isNull(entityLabels.roomId)))
      .run();
  }

  #renumberRooms(tx: Db): void {
    this.list(tx).forEach((room, position) => {
      tx.update(rooms).set({ position }).where(eq(rooms.id, room.id)).run();
    });
  }
}
