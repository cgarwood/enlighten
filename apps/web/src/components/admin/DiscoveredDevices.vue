<script setup lang="ts">
/**
 * Devices found on the network: those that aren't set up yet, and those that seem to have moved to
 * another address. Adding one only starts its form, through `add`.
 */
import type {
  DiscoveredDevice,
  DiscoveryOption,
  DiscoveryStatus,
  MovedDevice,
} from '@enlighten/core';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, type DeviceInfo } from '../../lib/api.ts';
import { live } from '../../lib/live.ts';
import type { DevicePreset } from './DeviceDialog.vue';

const props = defineProps<{
  /** The devices there are: adding or changing one changes what is new. */
  devices: DeviceInfo[];
  /** In the first-run setup: search at once, and leave out what matters only later. */
  setup?: boolean;
}>();
const emit = defineEmits<{ add: [preset: DevicePreset]; updated: [] }>();

/** How long a search is shown as busy: devices take a few seconds to answer. */
const SEARCH_MS = 7_000;

const status = ref<DiscoveryStatus>();
const error = ref<string>();
const busy = ref(false);
const searching = ref(false);
const showIgnored = ref(false);
let searchTimer: number | undefined;

/** Run something that may answer with the new status, showing what went wrong. */
async function attempt(work: () => Promise<DiscoveryStatus | void>) {
  busy.value = true;
  error.value = undefined;
  try {
    status.value = (await work()) ?? status.value;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function load() {
  try {
    status.value = await api.discovery();
  } catch {
    // The page itself says so when the server can't be reached.
  }
}
onMounted(async () => {
  await load();
  if (props.setup && status.value?.available && status.value.enabled) await search();
});
watch([() => live.discoveryVersion, () => props.devices], load);
watch(
  () => live.connection,
  (now) => now === 'connected' && void load(),
);
onBeforeUnmount(() => window.clearTimeout(searchTimer));

const search = () =>
  attempt(async () => {
    await api.searchDevices();
    searching.value = true;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => (searching.value = false), SEARCH_MS);
  });

const add = (found: DiscoveredDevice, option: DiscoveryOption) =>
  emit('add', { driverId: option.driverId, label: found.name, config: option.config });

const update = (moved: MovedDevice) =>
  attempt(async () => {
    try {
      await api.updateMoved(moved.deviceId, moved.address);
    } finally {
      emit('updated');
    }
    return api.discovery();
  });

const quiet =
  'h-11 rounded-lg px-3 text-sm text-ink-300 transition enabled:hover:bg-ink-700 disabled:opacity-50';
const solid =
  'h-11 rounded-lg bg-ink-700 transition enabled:hover:bg-ink-600 px-4 font-semibold disabled:opacity-50';
</script>

<template>
  <section v-if="status?.available" class="flex flex-col gap-2" aria-label="Found on the network">
    <ul
      v-if="status.moved.length"
      class="divide-y divide-ink-700 rounded-xl border border-pending/50 bg-ink-850"
    >
      <li v-for="m in status.moved" :key="m.deviceId" class="flex items-center gap-4 p-4">
        <div class="min-w-0 flex-1">
          <div class="font-semibold">{{ m.label }} seems to have a new address</div>
          <div class="text-sm text-ink-400">
            It can’t be reached where it was, and was just seen at {{ m.address }}.
          </div>
        </div>
        <button type="button" :class="solid" :disabled="busy" @click="update(m)">
          Use new address
        </button>
      </li>
    </ul>

    <div class="flex min-h-11 flex-wrap items-center gap-x-2">
      <h2 class="flex-1 text-sm font-medium text-ink-300">
        Found on the network
        <span v-if="status.found.length" class="text-ink-500">· {{ status.found.length }}</span>
      </h2>
      <template v-if="status.enabled">
        <button type="button" :class="quiet" :disabled="busy || searching" @click="search">
          {{ searching ? 'Searching…' : setup ? 'Search again' : 'Search now' }}
        </button>
        <button
          v-if="!setup"
          type="button"
          :class="quiet"
          :disabled="busy"
          @click="attempt(() => api.setDiscovery(false))"
        >
          Turn off
        </button>
      </template>
      <button
        v-else
        type="button"
        :class="quiet"
        :disabled="busy"
        @click="attempt(() => api.setDiscovery(true))"
      >
        Turn on
      </button>
    </div>

    <p v-if="error" class="text-sm text-live" role="alert">{{ error }}</p>
    <p v-if="status.enabled && status.problem" class="text-sm text-pending">
      Searching the network doesn’t fully work: {{ status.problem }}
    </p>

    <ul
      v-if="status.found.length"
      class="grid gap-3"
      :class="{ 'md:grid-cols-2': status.found.length > 1 }"
    >
      <li
        v-for="f in status.found"
        :key="f.key"
        class="flex flex-wrap items-center gap-2 rounded-xl border border-ink-700 p-4"
        :class="setup ? 'bg-ink-900' : 'bg-ink-850'"
      >
        <div class="min-w-40 flex-1">
          <div class="truncate font-semibold">{{ f.options[0]!.driverName }}</div>
          <div class="text-sm text-ink-400 wrap-anywhere">{{ f.name }} · {{ f.address }}</div>
        </div>
        <button
          v-if="!setup"
          type="button"
          :class="quiet"
          :disabled="busy"
          :aria-label="`Ignore ${f.options[0]!.driverName}, ${f.name}`"
          @click="attempt(() => api.ignoreFound(f.key))"
        >
          Ignore
        </button>
        <button
          v-for="option in f.options.slice(1)"
          :key="option.driverId"
          type="button"
          :class="quiet"
          @click="add(f, option)"
        >
          Add as {{ option.driverName }}
        </button>
        <button
          type="button"
          :class="solid"
          :aria-label="`Add ${f.options[0]!.driverName}, ${f.name}`"
          @click="add(f, f.options[0]!)"
        >
          Add
        </button>
      </li>
    </ul>
    <p v-else class="text-sm text-ink-400">
      <template v-if="status.enabled && searching">Looking for devices…</template>
      <template v-else-if="status.enabled">
        {{ setup && !devices.length ? 'Nothing found.' : 'Nothing new.' }} Not every device can be
        found this way, and only those on this server’s own network are; the rest can be added by
        address.
      </template>
      <template v-else>Off: Enlighten isn’t looking for devices.</template>
    </p>

    <div v-if="!setup && status.ignored.length" class="text-sm text-ink-400">
      <button
        type="button"
        class="min-h-11 underline decoration-ink-600 underline-offset-2 hover:text-ink-100"
        :aria-expanded="showIgnored"
        @click="showIgnored = !showIgnored"
      >
        {{ status.ignored.length }} ignored
      </button>
      <ul v-if="showIgnored">
        <li v-for="i in status.ignored" :key="i.key" class="flex items-center gap-2">
          <span class="min-w-0 truncate">{{ i.name }}</span>
          <button
            type="button"
            :class="quiet"
            :disabled="busy"
            :aria-label="`Stop ignoring ${i.name}`"
            @click="attempt(() => api.unignoreFound(i.key))"
          >
            Show again
          </button>
        </li>
      </ul>
    </div>
  </section>
</template>
