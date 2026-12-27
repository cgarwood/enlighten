/**
 * Rooms as the REST API gives them, and the building overview. See docs/protocol.md.
 */
import type { DeviceHealth, DeviceStatus } from './driver.ts';
import type { NamedRef, Room } from './entity.ts';
import type { EntityId } from './ids.ts';

/** A room with its zones in order and its overview's quick actions (entity ids). */
export interface RoomInfo extends Room {
  zones: NamedRef[];
  quickActions: string[];
}

/** One card of the building overview. */
export interface OverviewRoom {
  /** The room's id; null for the card of what is in no room (or every room, with none). */
  id: string | null;
  name: string;
  zones: NamedRef[];
  devices: ({
    id: string;
    label: string;
    status: DeviceStatus;
    statusMessage?: string;
    zone?: string;
  } & DeviceHealth)[];
  /** Its equipment: entities of its devices and those placed in it themselves. */
  entities: EntityId[];
  /** Scripts and automations whose files put them in this room. */
  routines: EntityId[];
  /** Checklists whose files put them in this room. */
  checklists: EntityId[];
  /** What its card offers to press, in order. */
  quickActions: { entityId: EntityId; name: string }[];
  /**
   * The service lock here: `off`, on and holding this room's panels (`held`), or on but
   * leaving them alone (`free`).
   */
  lock: 'off' | 'held' | 'free';
  /** How many adopted panels have it as their home room. */
  panels: number;
}

export interface Overview {
  site: NamedRef;
  /** The service lock's entity, to turn it on or off from the overview. */
  lockEntityId: EntityId;
  rooms: OverviewRoom[];
}
