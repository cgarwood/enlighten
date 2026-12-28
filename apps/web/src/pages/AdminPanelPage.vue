<script setup lang="ts">
/** One wall panel: its name, its home room, and what locks it. */
import type { PanelInfo } from '@enlighten/core';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PanelBadges from '../components/admin/PanelBadges.vue';
import PanelLock from '../components/admin/PanelLock.vue';
import RoomSelect from '../components/admin/RoomSelect.vue';
import AppDialog from '../components/ui/AppDialog.vue';
import TextField from '../components/ui/TextField.vue';
import { ApiError, api, type PanelLockInput } from '../lib/api.ts';
import { timeAgo } from '../lib/format.ts';
import { live } from '../lib/live.ts';
import { useRooms } from '../lib/rooms.ts';

const REFRESH_MS = 5_000;

const route = useRoute();
const router = useRouter();
const rooms = useRooms();
const panel = ref<PanelInfo>();
const loaded = ref(false);
const error = ref<string>();
const now = ref(Date.now());
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Shows the panel as the server has it, but leaves alone what is being edited. */
function show(next: PanelInfo | undefined) {
  const keepName = name.value !== (panel.value?.name ?? '');
  const keepLock = lockChanged.value;
  panel.value = next;
  if (!keepName) name.value = next?.name ?? '';
  if (!keepLock) lock.value = savedLock.value;
}

async function load() {
  try {
    const all = await api.panels();
    show(all.find((p) => p.id === route.params.id));
    loaded.value = true;
    error.value = undefined;
  } catch (e) {
    error.value = message(e);
  }
  now.value = Date.now();
}

// Keep "connected" and "locked" current.
let timer: number | undefined;
onMounted(() => {
  void load();
  timer = window.setInterval(load, REFRESH_MS);
});
onUnmounted(() => window.clearInterval(timer));
watch(() => live.panelLocksVersion, load);

const seen = computed(() => {
  if (!panel.value) return '';
  const { connected, lastSeenAt, createdAt } = panel.value;
  const last = connected
    ? 'Connected now'
    : lastSeenAt
      ? `Last seen ${timeAgo(lastSeenAt, now.value)}`
      : 'Never connected';
  return `${last} · adopted ${new Date(createdAt).toLocaleDateString()}`;
});

// --- name and room --------------------------------------------------------------------------

const name = ref('');
const nameError = ref<string>();
async function rename() {
  if (!panel.value) return;
  const next = name.value.trim();
  nameError.value = undefined;
  if (!next || next === panel.value.name) {
    name.value = panel.value.name;
    return;
  }
  try {
    const updated = await api.renamePanel(panel.value.id, next);
    name.value = updated.name;
    panel.value = { ...panel.value, name: updated.name };
  } catch (e) {
    nameError.value = e instanceof ApiError ? (e.fields.name ?? e.message) : message(e);
  }
}

const roomError = ref<string>();
async function setRoom(room: string | null) {
  roomError.value = undefined;
  try {
    await api.setPanelRoom(panel.value!.id, room);
  } catch (e) {
    roomError.value = message(e);
  }
  await load();
}

// --- lock -----------------------------------------------------------------------------------

const savedLock = computed<PanelLockInput | undefined>(
  () =>
    panel.value?.lock && {
      when: panel.value.lock.when,
      relockMinutes: panel.value.lock.relockMinutes,
    },
);
const lock = ref<PanelLockInput>();
const lockChanged = computed(() => JSON.stringify(lock.value) !== JSON.stringify(savedLock.value));
const lockErrors = ref<Record<string, string>>({});
const lockError = ref<string>();
const saving = ref(false);
/** Starts the form afresh, dropping a variable that was being made. */
const lockForm = ref(0);

function resetLock() {
  lock.value = savedLock.value;
  lockErrors.value = {};
  lockError.value = undefined;
  lockForm.value++;
}
async function saveLock() {
  if (!panel.value || !lock.value) return;
  saving.value = true;
  lockErrors.value = {};
  lockError.value = undefined;
  try {
    await api.setPanelLock(panel.value.id, lock.value);
    const all = await api.panels();
    panel.value = all.find((p) => p.id === route.params.id);
    resetLock();
  } catch (e) {
    if (e instanceof ApiError) lockErrors.value = e.fields;
    lockError.value = message(e);
  } finally {
    saving.value = false;
  }
}

// --- remove ---------------------------------------------------------------------------------

const removing = ref(false);
async function remove() {
  try {
    await api.removePanel(panel.value!.id);
    await router.replace('/admin/panels');
  } catch (e) {
    error.value = message(e);
  }
  removing.value = false;
}

const cardClass = 'flex flex-col gap-4 rounded-xl border border-ink-700 bg-ink-850 p-4';
const buttonClass = 'h-11 rounded-lg px-4 font-semibold';
</script>

<template>
  <main class="mx-auto flex max-w-4xl flex-col gap-6 p-4 sm:p-6">
    <header class="flex flex-col gap-1">
      <RouterLink to="/admin/panels" class="self-start py-1 text-sm text-accent">
        ‹ Panels
      </RouterLink>
      <template v-if="panel">
        <div class="flex items-center justify-between gap-4">
          <h1 class="min-w-0 truncate text-2xl font-semibold">{{ panel.name }}</h1>
          <PanelBadges :panel="panel" />
        </div>
        <p class="text-sm text-ink-400">{{ seen }}</p>
      </template>
    </header>

    <p v-if="error" class="text-live" role="alert">{{ error }}</p>
    <p v-if="!panel && loaded" class="text-ink-400">There is no such panel.</p>

    <template v-if="panel">
      <section :class="cardClass">
        <TextField
          v-model="name"
          label="Name"
          hint="Dashboards that list the old name still include it."
          :error="nameError"
          @change="rename"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
        />
        <div v-if="rooms.list.length" class="flex flex-col gap-1.5">
          <span class="text-sm text-ink-300">Home room</span>
          <RoomSelect
            :rooms="rooms.list"
            :room="panel.room"
            none="No home room"
            label="Home room"
            @change="setRoom"
          />
          <span v-if="roomError" class="text-sm text-live" role="alert">{{ roomError }}</span>
          <span v-else class="text-sm text-ink-400">It opens this room’s dashboard first.</span>
        </div>
      </section>

      <form :class="cardClass" @submit.prevent="saveLock">
        <div>
          <h2 class="font-semibold">Lock</h2>
          <p class="text-sm text-ink-400">
            While it is locked, nothing on it works except its emergency button. People who sign in
            are never locked.
          </p>
        </div>
        <p v-if="!panel.lock" class="text-sm text-pending">
          Not set: it never locks until you choose.
        </p>
        <p v-else-if="panel.lock.unreadable" class="text-sm text-pending">
          What locks it can’t be read now, so it stays
          {{ panel.lock.locked ? 'locked' : 'as it was' }}.
        </p>
        <PanelLock
          :key="lockForm"
          v-model="lock"
          :has-pin="panel.lock?.hasPin"
          :errors="lockErrors"
        />
        <p v-if="lockError" class="text-sm text-live" role="alert">{{ lockError }}</p>
        <div v-if="lockChanged" class="flex items-center justify-end gap-2">
          <span class="mr-auto text-sm text-pending">Not saved yet</span>
          <button type="button" :class="[buttonClass, 'bg-ink-700']" @click="resetLock">
            Cancel
          </button>
          <button
            type="submit"
            :class="[buttonClass, 'bg-accent text-ink-950 disabled:opacity-50']"
            :disabled="saving || !lock"
          >
            Save lock
          </button>
        </div>
      </form>

      <button
        type="button"
        class="h-11 self-start rounded-lg px-4 text-live hover:bg-live/10"
        @click="removing = true"
      >
        Remove panel
      </button>

      <AppDialog
        v-model:open="removing"
        :title="`Remove ${panel.name}?`"
        description="The tablet stops working at once and has to be paired again to come back."
      >
        <div class="flex justify-end gap-2">
          <button type="button" :class="[buttonClass, 'bg-ink-700']" @click="removing = false">
            Cancel
          </button>
          <button type="button" :class="[buttonClass, 'bg-live text-white']" @click="remove">
            Remove
          </button>
        </div>
      </AppDialog>
    </template>
  </main>
</template>
