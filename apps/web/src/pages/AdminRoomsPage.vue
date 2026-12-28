<script setup lang="ts">
/**
 * The rooms, in the overview's order; one opens a page of its own (AdminRoomPage.vue). Rooms
 * organise, as Home Assistant's areas do: a device is in a room (Admin › Devices), its entities
 * with it unless Admin › Entities says otherwise, and any panel or automation may still control
 * any room's equipment.
 */
import type { PanelInfo, RoomInfo } from '@enlighten/core';
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import AppDialog from '../components/ui/AppDialog.vue';
import TextField from '../components/ui/TextField.vue';
import { api, type DeviceInfo } from '../lib/api.ts';
import { useRooms } from '../lib/rooms.ts';

const router = useRouter();
const rooms = useRooms();
const devices = ref<DeviceInfo[]>();
const panels = ref<PanelInfo[]>();
const error = ref<string>();

onMounted(async () => {
  void rooms.reload();
  [devices.value, panels.value] = await Promise.all([
    api.devices().catch(() => undefined),
    api.panels().catch(() => undefined),
  ]);
});

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
function summary(room: RoomInfo): string {
  const parts: string[] = [];
  const devicesIn = devices.value?.filter((d) => d.room === room.id).length;
  const panelsIn = panels.value?.filter((p) => p.room === room.id).length;
  if (devicesIn !== undefined) parts.push(devicesIn ? count(devicesIn, 'device') : 'No devices');
  if (panelsIn) parts.push(count(panelsIn, 'panel'));
  if (room.quickActions.length) parts.push(count(room.quickActions.length, 'quick action'));
  return parts.join(' · ');
}

// --- order ------------------------------------------------------------------------------------

const ordering = ref(false);
async function move(index: number, by: -1 | 1) {
  const ids = rooms.list.map((r) => r.id);
  const [moved] = ids.splice(index, 1);
  ids.splice(index + by, 0, moved!);
  error.value = undefined;
  try {
    await api.orderRooms(ids);
    await rooms.reload();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

// --- add --------------------------------------------------------------------------------------

const adding = ref(false);
const name = ref('');
const addError = ref<string>();
const busy = ref(false);
function startAdd() {
  name.value = '';
  addError.value = undefined;
  adding.value = true;
}
async function add() {
  busy.value = true;
  addError.value = undefined;
  try {
    const room = await api.createRoom(name.value.trim());
    await rooms.reload();
    adding.value = false;
    await router.push(`/admin/rooms/${encodeURIComponent(room.id)}`);
  } catch (e) {
    addError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

const buttonClass = 'h-11 shrink-0 rounded-lg px-4 font-semibold';
const iconButton =
  'h-11 w-11 shrink-0 rounded-lg text-ink-300 hover:bg-ink-700 disabled:opacity-30';
</script>

<template>
  <main class="mx-auto flex max-w-4xl flex-col gap-6 p-4 sm:p-6">
    <header class="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
      <div>
        <h1 class="text-2xl font-semibold">Rooms</h1>
        <p class="text-sm text-ink-400">
          They organise equipment, panels and dashboards, and don’t limit what can control what.
        </p>
      </div>
      <div class="flex gap-2">
        <button
          v-if="rooms.list.length > 1"
          type="button"
          :class="[buttonClass, 'bg-ink-700']"
          :aria-pressed="ordering"
          @click="ordering = !ordering"
        >
          {{ ordering ? 'Done' : 'Reorder' }}
        </button>
        <button
          v-if="!ordering"
          type="button"
          :class="[buttonClass, 'bg-accent text-ink-950']"
          @click="startAdd"
        >
          Add room
        </button>
      </div>
    </header>

    <p v-if="error" class="text-live" role="alert">{{ error }}</p>

    <p
      v-if="rooms.loaded && rooms.list.length === 0"
      class="rounded-xl border border-ink-700 bg-ink-850 p-6 text-center text-ink-400"
    >
      No rooms yet. With only one room you don’t need any; add rooms when this server runs several.
    </p>
    <ul
      v-else-if="rooms.list.length"
      class="divide-y divide-ink-700 overflow-hidden rounded-xl border border-ink-700 bg-ink-850"
    >
      <li v-for="(room, index) in rooms.list" :key="room.id">
        <div v-if="ordering" class="flex min-h-18 items-center gap-1 px-4">
          <span class="min-w-0 flex-1 truncate font-semibold">{{ room.name }}</span>
          <button
            type="button"
            :class="iconButton"
            :disabled="index === 0"
            :aria-label="`Move ${room.name} up`"
            @click="move(index, -1)"
          >
            ↑
          </button>
          <button
            type="button"
            :class="iconButton"
            :disabled="index === rooms.list.length - 1"
            :aria-label="`Move ${room.name} down`"
            @click="move(index, 1)"
          >
            ↓
          </button>
        </div>
        <RouterLink
          v-else
          :to="`/admin/rooms/${encodeURIComponent(room.id)}`"
          class="flex min-h-18 items-center gap-4 px-4 py-3 transition hover:bg-ink-800"
        >
          <span class="min-w-0 flex-1">
            <span class="block truncate font-semibold">{{ room.name }}</span>
            <span class="block truncate text-sm text-ink-400">{{ summary(room) }}</span>
          </span>
          <span class="text-xl text-ink-400" aria-hidden="true">›</span>
        </RouterLink>
      </li>
    </ul>

    <AppDialog v-model:open="adding" title="Add room">
      <form class="flex flex-col gap-4" @submit.prevent="add">
        <TextField
          v-model="name"
          label="Name"
          placeholder="Youth room, Lobby…"
          :error="addError"
          required
          autofocus
        />
        <div class="mt-2 flex justify-end gap-2">
          <button type="button" :class="[buttonClass, 'bg-ink-700']" @click="adding = false">
            Cancel
          </button>
          <button
            type="submit"
            :class="[buttonClass, 'bg-accent text-ink-950 disabled:opacity-50']"
            :disabled="busy || !name.trim()"
          >
            Add room
          </button>
        </div>
      </form>
    </AppDialog>
  </main>
</template>
