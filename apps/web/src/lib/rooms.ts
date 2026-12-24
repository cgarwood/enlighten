/**
 * The rooms and their zones (Admin › Rooms), fetched once and again whenever an admin changes
 * rooms or labels, for pickers and lists.
 */
import { reactive, watch } from 'vue';
import type { RoomInfo } from '@enlighten/core';
import { api } from './api.ts';
import { live } from './live.ts';

const state = reactive<{ list: RoomInfo[]; loaded: boolean }>({ list: [], loaded: false });
let started = false;

async function load(): Promise<void> {
  try {
    state.list = await api.rooms();
    state.loaded = true;
  } catch {
    // Not signed in yet, or the server is away: pickers just show no rooms.
  }
}

/** The rooms, kept current. */
export function useRooms(): {
  readonly list: RoomInfo[];
  readonly loaded: boolean;
  reload(): Promise<void>;
} {
  if (!started) {
    started = true;
    void load();
    watch(
      () => live.labelsVersion,
      () => void load(),
    );
  }
  return {
    get list() {
      return state.list;
    },
    get loaded() {
      return state.loaded;
    },
    reload: load,
  };
}

/** A room's name by id, or the id itself. */
export function roomName(rooms: readonly RoomInfo[], id: string | undefined): string | undefined {
  if (!id) return undefined;
  return rooms.find((r) => r.id === id)?.name ?? id;
}

/** A zone's name by id, from any room. */
export function zoneName(rooms: readonly RoomInfo[], id: string | undefined): string | undefined {
  if (!id) return undefined;
  for (const room of rooms) {
    const zone = room.zones.find((z) => z.id === id);
    if (zone) return zone.name;
  }
  return undefined;
}
