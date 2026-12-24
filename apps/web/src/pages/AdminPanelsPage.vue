<script setup lang="ts">
/**
 * Adopt wall panels by the code they show, rename or remove them, and give each a home room:
 * the room it opens a dashboard for, and the one `service-lock.yaml`'s `rooms` counts it in.
 */
import type { PanelInfo, PendingPairing } from '@enlighten/core';
import { onMounted, onUnmounted, ref } from 'vue';
import RoomZoneSelect from '../components/admin/RoomZoneSelect.vue';
import AppDialog from '../components/ui/AppDialog.vue';
import TextField from '../components/ui/TextField.vue';
import { ApiError, api } from '../lib/api.ts';
import { describeUserAgent, timeAgo } from '../lib/format.ts';
import { useRooms } from '../lib/rooms.ts';

const rooms = useRooms();
const roomError = ref<string>();

async function setRoom(panel: PanelInfo, room: string | null) {
  roomError.value = undefined;
  try {
    const updated = await api.setPanelRoom(panel.id, room);
    if (updated.room) panel.room = updated.room;
    else delete panel.room;
  } catch (error) {
    roomError.value = error instanceof Error ? error.message : String(error);
  }
}

const REFRESH_MS = 5_000;

const panels = ref<PanelInfo[]>([]);
const pending = ref<PendingPairing[]>([]);
const loadError = ref<string>();
const now = ref(Date.now());

async function load() {
  try {
    [panels.value, pending.value] = await Promise.all([api.panels(), api.pendingPairings()]);
    loadError.value = undefined;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error);
  }
  now.value = Date.now();
}

// Keep "connected" and the waiting tablets current.
let timer: number | undefined;
onMounted(() => {
  void load();
  timer = window.setInterval(load, REFRESH_MS);
});
onUnmounted(() => window.clearInterval(timer));

const buttonClass = 'h-11 rounded-lg px-4 font-semibold';

// --- adopt ----------------------------------------------------------------------------------

const adopting = ref(false);
const code = ref('');
const name = ref('');
const errors = ref<Record<string, string>>({});
const formError = ref<string>();
const busy = ref(false);

function startAdopt() {
  code.value = '';
  name.value = '';
  errors.value = {};
  formError.value = undefined;
  adopting.value = true;
}

async function adopt() {
  busy.value = true;
  errors.value = {};
  formError.value = undefined;
  try {
    await api.adoptPanel({ code: code.value, name: name.value });
    adopting.value = false;
    await load();
  } catch (error) {
    if (error instanceof ApiError) errors.value = error.fields;
    formError.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}

// --- rename ---------------------------------------------------------------------------------

const renaming = ref<PanelInfo>();
const newName = ref('');
const renameError = ref<string>();

function startRename(panel: PanelInfo) {
  renaming.value = panel;
  newName.value = panel.name;
  renameError.value = undefined;
}

async function rename() {
  if (!renaming.value) return;
  try {
    await api.renamePanel(renaming.value.id, newName.value);
    renaming.value = undefined;
    await load();
  } catch (error) {
    renameError.value =
      error instanceof ApiError ? (error.fields.name ?? error.message) : String(error);
  }
}

// --- remove ---------------------------------------------------------------------------------

const removing = ref<PanelInfo>();
async function remove() {
  if (!removing.value) return;
  await api.removePanel(removing.value.id);
  removing.value = undefined;
  await load();
}
</script>

<template>
  <main class="mx-auto flex max-w-4xl flex-col gap-6 p-6">
    <header class="flex items-center justify-between gap-4">
      <div>
        <h1 class="text-2xl font-semibold">Panels</h1>
        <p class="text-sm text-ink-400">
          Wall tablets and kiosks. They don’t sign in: adopt each one once with the code it shows.
        </p>
      </div>
      <button
        type="button"
        :class="[buttonClass, 'shrink-0 bg-accent text-ink-950']"
        @click="startAdopt"
      >
        Adopt panel
      </button>
    </header>

    <p v-if="loadError" class="text-live">{{ loadError }}</p>

    <section
      v-if="pending.length"
      class="flex flex-col gap-2 rounded-xl border border-pending/40 bg-pending/10 p-4"
    >
      <h2 class="font-semibold text-pending">
        {{ pending.length === 1 ? 'A screen is' : `${pending.length} screens are` }} waiting to pair
      </h2>
      <ul class="text-sm text-ink-300">
        <li v-for="p in pending" :key="p.createdAt + p.ip">
          {{ describeUserAgent(p.userAgent) }} at {{ p.ip }}, {{ timeAgo(p.createdAt, now) }}
        </li>
      </ul>
      <p class="text-sm text-ink-400">To adopt one, enter the code shown on its screen.</p>
    </section>

    <p v-if="roomError" class="text-live" role="alert">{{ roomError }}</p>
    <ul class="divide-y divide-ink-700 rounded-xl border border-ink-700 bg-ink-850">
      <li v-if="panels.length === 0" class="p-6 text-center text-ink-400">
        No panels yet. Open Enlighten on a tablet and choose “Pair this screen”.
      </li>
      <li v-for="panel in panels" :key="panel.id" class="flex items-center gap-4 p-4">
        <div class="min-w-0 flex-1">
          <span class="block truncate font-semibold">{{ panel.name }}</span>
          <span class="block truncate text-sm text-ink-400">
            <template v-if="panel.connected">Connected now</template>
            <template v-else-if="panel.lastSeenAt">
              Last seen {{ timeAgo(panel.lastSeenAt, now) }}
            </template>
            <template v-else>Never connected</template>
            · adopted {{ new Date(panel.createdAt).toLocaleDateString() }}
          </span>
        </div>
        <span
          class="rounded-full px-2.5 py-1 text-xs font-semibold"
          :class="panel.connected ? 'bg-cue/15 text-cue' : 'bg-ink-700 text-ink-300'"
        >
          {{ panel.connected ? 'Online' : 'Offline' }}
        </span>
        <RoomZoneSelect
          v-if="rooms.list.length"
          :rooms="rooms.list"
          :room="panel.room"
          rooms-only
          none="No home room"
          :label="`Home room of ${panel.name}`"
          class="w-40 shrink-0"
          @change="setRoom(panel, $event.room)"
        />
        <button
          type="button"
          class="h-11 rounded-lg px-3 text-sm text-ink-300 hover:bg-ink-700 hover:text-ink-100"
          @click="startRename(panel)"
        >
          Rename
        </button>
        <button
          type="button"
          class="h-11 rounded-lg px-3 text-sm text-ink-300 hover:bg-ink-700 hover:text-live"
          @click="removing = panel"
        >
          Remove
        </button>
      </li>
    </ul>

    <AppDialog
      v-model:open="adopting"
      title="Adopt panel"
      description="Enter the code shown on the tablet, and a name that says where it is."
    >
      <form class="flex flex-col gap-4" @submit.prevent="adopt">
        <TextField
          v-model="code"
          label="Code on the tablet"
          placeholder="XXXX-XXXX"
          autocomplete="off"
          :error="errors.code"
          code
          required
          autofocus
        />
        <TextField
          v-model="name"
          label="Panel name"
          placeholder="Booth left, Stage right wall…"
          :error="errors.name"
          required
        />
        <p v-if="formError && !Object.keys(errors).length" class="text-sm text-live">
          {{ formError }}
        </p>
        <div class="mt-2 flex justify-end gap-2">
          <button type="button" :class="[buttonClass, 'bg-ink-700']" @click="adopting = false">
            Cancel
          </button>
          <button
            type="submit"
            :class="[buttonClass, 'bg-accent text-ink-950 disabled:opacity-50']"
            :disabled="busy"
          >
            Adopt
          </button>
        </div>
      </form>
    </AppDialog>

    <AppDialog
      :open="renaming !== undefined"
      :title="`Rename ${renaming?.name}`"
      description="Dashboards and the service lock that list the old name still include it."
      @update:open="(value: boolean) => !value && (renaming = undefined)"
    >
      <form class="flex flex-col gap-4" @submit.prevent="rename">
        <TextField v-model="newName" label="Panel name" :error="renameError" required autofocus />
        <div class="mt-2 flex justify-end gap-2">
          <button type="button" :class="[buttonClass, 'bg-ink-700']" @click="renaming = undefined">
            Cancel
          </button>
          <button type="submit" :class="[buttonClass, 'bg-accent text-ink-950']">Save</button>
        </div>
      </form>
    </AppDialog>

    <AppDialog
      :open="removing !== undefined"
      :title="`Remove ${removing?.name}?`"
      description="The tablet stops working at once and has to be paired again to come back."
      @update:open="(value: boolean) => !value && (removing = undefined)"
    >
      <div class="flex justify-end gap-2">
        <button type="button" :class="[buttonClass, 'bg-ink-700']" @click="removing = undefined">
          Cancel
        </button>
        <button type="button" :class="[buttonClass, 'bg-live text-white']" @click="remove">
          Remove
        </button>
      </div>
    </AppDialog>
  </main>
</template>
