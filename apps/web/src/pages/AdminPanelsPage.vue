<script setup lang="ts">
/** The wall panels, and adopting one by the code it shows. One opens its own page (AdminPanelPage.vue). */
import type { PanelInfo, PendingPairing } from '@enlighten/core';
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import PanelBadges from '../components/admin/PanelBadges.vue';
import PanelLock from '../components/admin/PanelLock.vue';
import AppDialog from '../components/ui/AppDialog.vue';
import TextField from '../components/ui/TextField.vue';
import { ApiError, api, type PanelLockInput } from '../lib/api.ts';
import { describeUserAgent, timeAgo } from '../lib/format.ts';
import { live } from '../lib/live.ts';
import { loadLockSources, lockedBy, type LockSource } from '../lib/panel-lock.ts';
import { roomName, useRooms } from '../lib/rooms.ts';

const router = useRouter();
const rooms = useRooms();
const REFRESH_MS = 5_000;

const panels = ref<PanelInfo[]>([]);
const pending = ref<PendingPairing[]>([]);
const loaded = ref(false);
const loadError = ref<string>();
const now = ref(Date.now());
/** To name what locks a panel. */
const sources = ref<LockSource[]>([]);

async function load() {
  try {
    [panels.value, pending.value] = await Promise.all([api.panels(), api.pendingPairings()]);
    loaded.value = true;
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
watch(() => live.panelLocksVersion, load);
async function loadNames() {
  // Without the names, the list shows references.
  sources.value = await loadLockSources().catch(() => []);
}
watch(() => live.labelsVersion, loadNames, { immediate: true });

function summary(panel: PanelInfo): string {
  const lock = lockedBy(panel, sources.value);
  const room = roomName(rooms.list, panel.room);
  return room ? `${room} · ${lock}` : lock;
}

const buttonClass = 'h-11 rounded-lg px-4 font-semibold';

// --- adopt ----------------------------------------------------------------------------------

const adopting = ref(false);
const code = ref('');
const name = ref('');
const lock = ref<PanelLockInput>();
const errors = ref<Record<string, string>>({});
const formError = ref<string>();
const busy = ref(false);

function startAdopt() {
  code.value = '';
  name.value = '';
  lock.value = undefined;
  errors.value = {};
  formError.value = undefined;
  adopting.value = true;
}

async function adopt() {
  if (!lock.value) return;
  busy.value = true;
  errors.value = {};
  formError.value = undefined;
  try {
    const panel = await api.adoptPanel({
      code: code.value,
      name: name.value,
      lock: lock.value,
    });
    adopting.value = false;
    await router.push(`/admin/panels/${encodeURIComponent(panel.id)}`);
  } catch (error) {
    if (error instanceof ApiError) errors.value = error.fields;
    formError.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="mx-auto flex max-w-4xl flex-col gap-6 p-4 sm:p-6">
    <header class="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
      <div>
        <h1 class="text-2xl font-semibold">Panels</h1>
        <p class="text-sm text-ink-400">
          Wall tablets and kiosks. They don’t sign in: adopt each one once with the code it shows.
        </p>
      </div>
      <button
        type="button"
        :class="[buttonClass, 'shrink-0 self-start bg-accent text-ink-950 sm:self-auto']"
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

    <p
      v-if="loaded && panels.length === 0"
      class="rounded-xl border border-ink-700 bg-ink-850 p-6 text-center text-ink-400"
    >
      No panels yet. Open Enlighten on a tablet and choose “Pair this screen”.
    </p>
    <ul
      v-else-if="panels.length"
      class="divide-y divide-ink-700 overflow-hidden rounded-xl border border-ink-700 bg-ink-850"
    >
      <li v-for="panel in panels" :key="panel.id">
        <RouterLink
          :to="`/admin/panels/${encodeURIComponent(panel.id)}`"
          class="flex min-h-18 items-center gap-4 px-4 py-3 transition hover:bg-ink-800"
        >
          <span class="min-w-0 flex-1">
            <span class="block truncate font-semibold">{{ panel.name }}</span>
            <span
              class="block truncate text-sm"
              :class="!panel.lock || panel.lock.unreadable ? 'text-pending' : 'text-ink-400'"
            >
              {{ summary(panel) }}
            </span>
          </span>
          <PanelBadges :panel="panel" />
          <span class="text-xl text-ink-400" aria-hidden="true">›</span>
        </RouterLink>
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
        <PanelLock v-model="lock" :errors="errors" />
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
            :disabled="busy || !lock"
          >
            Adopt
          </button>
        </div>
      </form>
    </AppDialog>
  </main>
</template>
