<script setup lang="ts">
/**
 * Rooms and the zones inside them, in order, and what the building overview offers for each
 * room. Rooms organise, as Home Assistant's areas do: a device is in a room (Admin › Devices),
 * its entities with it unless Admin › Entities says otherwise, and any panel or automation may
 * still control any room's equipment.
 */
import type { PanelInfo, RoomInfo } from '@enlighten/core';
import { computed, onMounted, ref } from 'vue';
import { api, type DeviceInfo } from '../lib/api.ts';
import { editorApi, type EntityInfo } from '../editor/api.ts';
import { useRooms } from '../lib/rooms.ts';

const rooms = useRooms();
const devices = ref<DeviceInfo[]>([]);
const panels = ref<PanelInfo[]>([]);
const candidates = ref<EntityInfo[]>([]);
const error = ref<string>();

async function loadOthers() {
  const [d, p, e] = await Promise.all([
    api.devices().catch(() => []),
    api.panels().catch(() => []),
    editorApi.entities().catch(() => []),
  ]);
  devices.value = d;
  panels.value = p;
  candidates.value = e;
}
onMounted(() => {
  void rooms.reload();
  void loadOthers();
});

async function call(work: () => Promise<unknown>): Promise<boolean> {
  error.value = undefined;
  try {
    await work();
    await rooms.reload();
    return true;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    return false;
  }
}

// --- rooms ------------------------------------------------------------------------------------

const newRoom = ref('');
async function addRoom() {
  const name = newRoom.value.trim();
  if (name && (await call(() => api.createRoom(name)))) newRoom.value = '';
}

function renameRoom(room: RoomInfo, event: Event) {
  const input = event.target as HTMLInputElement;
  const name = input.value.trim();
  if (name === room.name) return;
  if (!name) {
    input.value = room.name;
    return;
  }
  void call(() => api.updateRoom(room.id, { name })).then((ok) => {
    if (!ok) input.value = room.name;
  });
}

function moveRoom(index: number, by: -1 | 1) {
  const ids = rooms.list.map((r) => r.id);
  const [moved] = ids.splice(index, 1);
  ids.splice(index + by, 0, moved!);
  void call(() => api.orderRooms(ids));
}

const devicesIn = (room: RoomInfo) => devices.value.filter((d) => d.room === room.id);
const panelsIn = (room: RoomInfo) => panels.value.filter((p) => p.room === room.id);

async function removeRoom(room: RoomInfo) {
  const count = devicesIn(room).length;
  const what =
    count === 0 ? '' : ` ${count === 1 ? '1 device is' : `${count} devices are`} then in no room.`;
  if (!window.confirm(`Remove “${room.name}” and its zones?${what}`)) return;
  if (await call(() => api.removeRoom(room.id))) await loadOthers();
}

// --- zones ------------------------------------------------------------------------------------

const newZone = ref<Record<string, string>>({});
async function addZone(room: RoomInfo) {
  const name = (newZone.value[room.id] ?? '').trim();
  if (name && (await call(() => api.createZone(room.id, name)))) {
    newZone.value = { ...newZone.value, [room.id]: '' };
  }
}

function renameZone(zone: { id: string; name: string }, event: Event) {
  const input = event.target as HTMLInputElement;
  const name = input.value.trim();
  if (name === zone.name) return;
  if (!name) {
    input.value = zone.name;
    return;
  }
  void call(() => api.renameZone(zone.id, name)).then((ok) => {
    if (!ok) input.value = zone.name;
  });
}

function moveZone(room: RoomInfo, index: number, by: -1 | 1) {
  const ids = room.zones.map((z) => z.id);
  const [moved] = ids.splice(index, 1);
  ids.splice(index + by, 0, moved!);
  void call(() => api.orderZones(room.id, ids));
}

async function removeZone(zone: { id: string; name: string }) {
  if (!window.confirm(`Remove the zone “${zone.name}”? What was in it stays in the room.`)) return;
  await call(() => api.removeZone(zone.id));
}

// --- quick actions ----------------------------------------------------------------------------

/** What a quick action can be: scripts, scenes and anything that fires. */
const pressable = computed(() =>
  candidates.value
    .filter((e) => e.capabilities.includes('run') || e.capabilities.includes('trigger'))
    .sort((a, b) => a.name.localeCompare(b.name)),
);
const nameOf = (id: string) => candidates.value.find((e) => e.id === id)?.name ?? id;

function setActions(room: RoomInfo, quickActions: string[]) {
  void call(() => api.updateRoom(room.id, { quickActions }));
}
function addAction(room: RoomInfo, event: Event) {
  const select = event.target as HTMLSelectElement;
  const id = select.value;
  select.value = '';
  if (id && !room.quickActions.includes(id)) setActions(room, [...room.quickActions, id]);
}
function moveAction(room: RoomInfo, index: number, by: -1 | 1) {
  const ids = [...room.quickActions];
  const [moved] = ids.splice(index, 1);
  ids.splice(index + by, 0, moved!);
  setActions(room, ids);
}

const inputClass =
  'h-11 rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent';
const iconButton = 'h-10 w-9 shrink-0 rounded-lg text-ink-300 hover:bg-ink-700 disabled:opacity-30';
</script>

<template>
  <main class="mx-auto flex max-w-5xl flex-col gap-6 p-4 sm:p-6">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div class="max-w-2xl">
        <h1 class="text-2xl font-semibold">Rooms</h1>
        <p class="text-sm text-ink-400">
          Rooms organise equipment, panels and dashboards, and each gets a card on the
          <RouterLink to="/overview" class="text-accent">building overview</RouterLink>. They don’t
          limit anything: any panel or automation can control any room. Put devices in rooms under
          <RouterLink to="/admin/devices" class="text-accent">Devices</RouterLink>.
        </p>
      </div>
      <form class="flex w-full gap-2 sm:w-auto" @submit.prevent="addRoom">
        <input
          v-model="newRoom"
          type="text"
          maxlength="200"
          placeholder="New room, e.g. Youth room"
          aria-label="New room"
          :class="[inputClass, 'min-w-0 flex-1 sm:w-64 sm:flex-none']"
        />
        <button
          type="submit"
          class="h-11 shrink-0 rounded-lg bg-accent px-4 font-semibold whitespace-nowrap text-ink-950 disabled:opacity-50"
          :disabled="!newRoom.trim()"
        >
          Add room
        </button>
      </form>
    </header>

    <p v-if="error" class="text-live" role="alert">{{ error }}</p>

    <p
      v-if="rooms.loaded && rooms.list.length === 0"
      class="rounded-xl border border-ink-700 bg-ink-850 p-6 text-center text-ink-400"
    >
      No rooms yet. With only one room you don’t need any; add rooms when this server runs several.
    </p>

    <article
      v-for="(room, index) in rooms.list"
      :key="room.id"
      class="flex flex-col gap-4 rounded-2xl border border-ink-700 bg-ink-850 p-4"
    >
      <div class="flex flex-wrap items-center gap-2">
        <input
          :value="room.name"
          type="text"
          maxlength="200"
          :aria-label="`Name of ${room.name}`"
          :class="[inputClass, 'min-w-0 flex-1 basis-full text-lg font-semibold sm:basis-0']"
          @change="renameRoom(room, $event)"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
        />
        <span
          class="rounded-md bg-ink-800 px-2 py-1 font-mono text-xs text-ink-300"
          title="What automations and dashboards call it, e.g. target: { room: … }. It stays when the room is renamed."
        >
          {{ room.id }}
        </span>
        <button
          type="button"
          :class="iconButton"
          :disabled="index === 0"
          :aria-label="`Move ${room.name} up`"
          @click="moveRoom(index, -1)"
        >
          ↑
        </button>
        <button
          type="button"
          :class="iconButton"
          :disabled="index === rooms.list.length - 1"
          :aria-label="`Move ${room.name} down`"
          @click="moveRoom(index, 1)"
        >
          ↓
        </button>
        <button
          type="button"
          class="h-10 shrink-0 rounded-lg px-3 text-sm text-ink-300 hover:bg-ink-700 hover:text-live"
          @click="removeRoom(room)"
        >
          Remove
        </button>
      </div>

      <div class="grid grid-cols-1 gap-4 md:grid-cols-3 [&>section]:min-w-0">
        <!-- Zones -->
        <section class="flex flex-col gap-2">
          <h2 class="text-sm font-semibold text-ink-300">Zones</h2>
          <p v-if="room.zones.length === 0" class="text-sm text-ink-400">
            Optional: areas such as Stage or Booth.
          </p>
          <ul class="flex flex-col gap-1.5">
            <li v-for="(zone, z) in room.zones" :key="zone.id" class="flex items-center gap-1">
              <input
                :value="zone.name"
                type="text"
                maxlength="200"
                :aria-label="`Name of ${zone.name}`"
                :class="[inputClass, 'h-10 min-w-0 flex-1']"
                @change="renameZone(zone, $event)"
                @keydown.enter="($event.target as HTMLInputElement).blur()"
              />
              <button
                type="button"
                :class="iconButton"
                :disabled="z === 0"
                :aria-label="`Move ${zone.name} up`"
                @click="moveZone(room, z, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                :class="iconButton"
                :disabled="z === room.zones.length - 1"
                :aria-label="`Move ${zone.name} down`"
                @click="moveZone(room, z, 1)"
              >
                ↓
              </button>
              <button
                type="button"
                :class="[iconButton, 'hover:text-live']"
                :aria-label="`Remove ${zone.name}`"
                @click="removeZone(zone)"
              >
                ✕
              </button>
            </li>
          </ul>
          <form class="flex gap-1.5" @submit.prevent="addZone(room)">
            <input
              v-model="newZone[room.id]"
              type="text"
              maxlength="200"
              placeholder="New zone"
              :aria-label="`New zone in ${room.name}`"
              :class="[inputClass, 'h-10 min-w-0 flex-1']"
            />
            <button
              type="submit"
              class="h-10 rounded-lg bg-ink-700 px-3 font-semibold hover:bg-ink-600 disabled:opacity-50"
              :disabled="!(newZone[room.id] ?? '').trim()"
            >
              Add
            </button>
          </form>
        </section>

        <!-- Quick actions -->
        <section class="flex flex-col gap-2">
          <h2 class="text-sm font-semibold text-ink-300">Quick actions on the overview</h2>
          <p v-if="room.quickActions.length === 0" class="text-sm text-ink-400">
            None yet, e.g. the room’s “Room on” and “Room off” scripts.
          </p>
          <ul class="flex flex-col gap-1.5">
            <li
              v-for="(id, a) in room.quickActions"
              :key="id"
              class="flex min-h-10 items-center gap-1 rounded-lg bg-ink-900 pl-3"
            >
              <span class="min-w-0 flex-1 truncate text-sm" :title="id">{{ nameOf(id) }}</span>
              <button
                type="button"
                :class="iconButton"
                :disabled="a === 0"
                :aria-label="`Move ${nameOf(id)} up`"
                @click="moveAction(room, a, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                :class="iconButton"
                :disabled="a === room.quickActions.length - 1"
                :aria-label="`Move ${nameOf(id)} down`"
                @click="moveAction(room, a, 1)"
              >
                ↓
              </button>
              <button
                type="button"
                :class="[iconButton, 'hover:text-live']"
                :aria-label="`Remove ${nameOf(id)}`"
                @click="
                  setActions(
                    room,
                    room.quickActions.filter((x) => x !== id),
                  )
                "
              >
                ✕
              </button>
            </li>
          </ul>
          <select
            :class="[inputClass, 'h-10 w-full min-w-0']"
            :aria-label="`Add a quick action to ${room.name}`"
            value=""
            @change="addAction(room, $event)"
          >
            <option value="" disabled>Add a script or scene…</option>
            <option
              v-for="e in pressable.filter((p) => !room.quickActions.includes(p.id))"
              :key="e.id"
              :value="e.id"
            >
              {{ e.room ? `${e.room.name} › ` : '' }}{{ e.name }}
            </option>
          </select>
        </section>

        <!-- What is in it -->
        <section class="flex flex-col gap-2">
          <h2 class="text-sm font-semibold text-ink-300">
            Devices <span class="text-ink-500">· {{ devicesIn(room).length }}</span>
          </h2>
          <p v-if="devicesIn(room).length === 0" class="text-sm text-ink-400">None yet.</p>
          <ul class="flex flex-wrap gap-1.5">
            <li
              v-for="d in devicesIn(room)"
              :key="d.id"
              class="rounded-lg bg-ink-800 px-2 py-1 text-sm"
            >
              {{ d.label }}
            </li>
          </ul>
          <p class="text-sm text-ink-400">
            {{ panelsIn(room).length }}
            {{ panelsIn(room).length === 1 ? 'panel has' : 'panels have' }} it as home room
            (<RouterLink to="/admin/panels" class="text-accent">Panels</RouterLink>).
          </p>
        </section>
      </div>
    </article>
  </main>
</template>
