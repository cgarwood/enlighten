<script setup lang="ts">
/** First run, step 3: the equipment to control, or simulated devices to try things with. */
import { computed, onMounted, ref } from 'vue';
import DeviceDialog, { type DevicePreset } from '../components/admin/DeviceDialog.vue';
import DeviceStatusChip from '../components/admin/DeviceStatusChip.vue';
import { api, type DeviceInfo } from '../lib/api.ts';
import { goToSetupStep } from '../lib/auth.ts';
import { useDevices } from '../lib/devices.ts';
import { useRooms } from '../lib/rooms.ts';

const { drivers, devices, loadError, load, statusOf } = useDevices();
const rooms = useRooms();
onMounted(() => rooms.reload());

const error = ref<string>();
const busy = ref(false);

/** Run something, showing what went wrong. */
async function attempt(work: () => Promise<unknown>) {
  busy.value = true;
  error.value = undefined;
  try {
    await work();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

// ---------- Adding ----------

const search = ref('');
const types = computed(() => {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  return drivers.value
    .filter((d) => d.id !== 'simulator')
    .filter((d) => {
      const text = `${d.name} ${d.manufacturer ?? ''} ${d.description ?? ''}`.toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => a.name.localeCompare(b.name));
});

const open = ref(false);
const editing = ref<DeviceInfo>();
const preset = ref<DevicePreset>();

function add(driverId: string) {
  editing.value = undefined;
  preset.value = { driverId };
  open.value = true;
}
function edit(device: DeviceInfo) {
  editing.value = device;
  preset.value = undefined;
  open.value = true;
}
const remove = (device: DeviceInfo) =>
  attempt(async () => {
    await api.deleteDevice(device.id);
    await load();
  });

// ---------- Simulated devices ----------

const SIMULATED = [
  { label: 'dLive (sim)', profile: 'dlive' },
  { label: 'ATEM (sim)', profile: 'atem' },
  { label: 'Power (sim)', profile: 'power' },
];
const hasSimulated = computed(() => devices.value.some((d) => d.driverId === 'simulator'));
const addSimulated = () =>
  attempt(async () => {
    try {
      for (const { label, profile } of SIMULATED) {
        await api.createDevice({
          driverId: 'simulator',
          label,
          enabled: true,
          config: { profile },
          secrets: {},
          room: rooms.list[0]?.id ?? null,
        });
      }
    } finally {
      await load();
    }
  });
</script>

<template>
  <div class="flex flex-col gap-6">
    <header class="flex flex-col gap-2">
      <h1 class="text-2xl font-semibold">Add your equipment</h1>
      <p class="text-ink-300">
        Add what you want to control. You’ll usually need its IP address. One or two is enough to
        start with; the rest can wait.
      </p>
    </header>

    <p v-if="loadError" class="text-live" role="alert">{{ loadError }}</p>

    <section v-if="devices.length" class="flex flex-col gap-2">
      <h2 class="text-sm font-medium text-ink-300">Added</h2>
      <ul class="divide-y divide-ink-700 rounded-xl border border-ink-700 bg-ink-850">
        <li v-for="device in devices" :key="device.id" class="flex items-center gap-3 px-4 py-3">
          <div class="min-w-0 flex-1">
            <div class="truncate font-semibold">{{ device.label }}</div>
            <div class="text-sm text-ink-400">
              {{ statusOf(device).message ?? device.driverName }}
            </div>
          </div>
          <DeviceStatusChip :status="statusOf(device).status" />
          <button
            type="button"
            class="h-11 rounded-lg px-3 text-sm text-ink-300 hover:bg-ink-700"
            :aria-label="`Edit ${device.label}`"
            @click="edit(device)"
          >
            Edit
          </button>
          <button
            type="button"
            class="h-11 rounded-lg px-3 text-sm text-ink-300 hover:bg-ink-700 hover:text-live"
            :aria-label="`Remove ${device.label}`"
            :disabled="busy"
            @click="remove(device)"
          >
            Remove
          </button>
        </li>
      </ul>
    </section>

    <section
      v-if="!hasSimulated"
      class="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-dashed border-ink-600 px-4 py-3"
    >
      <div class="min-w-60 flex-1">
        <h2 class="font-semibold">Not next to your equipment?</h2>
        <p class="text-sm text-ink-400">
          Try Enlighten with a simulated sound desk, video switcher and lights. You can remove them
          at any time.
        </p>
      </div>
      <button
        type="button"
        class="h-11 rounded-lg bg-ink-700 px-4 font-semibold disabled:opacity-50"
        :disabled="busy"
        @click="addSimulated"
      >
        Add simulated devices
      </button>
    </section>

    <section class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-sm font-medium text-ink-300">Choose a type of device</h2>
        <input
          v-model="search"
          type="search"
          placeholder="Search"
          aria-label="Search device types"
          class="h-11 w-full rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent sm:w-64"
        />
      </div>
      <ul class="grid gap-3 sm:grid-cols-2">
        <li v-for="d in types" :key="d.id">
          <button
            type="button"
            class="flex h-full w-full flex-col gap-1 rounded-xl border border-ink-700 bg-ink-850 px-4 py-3 text-left hover:border-ink-600"
            @click="add(d.id)"
          >
            <span class="font-semibold">{{ d.name }}</span>
            <span class="line-clamp-2 text-sm text-ink-400">{{ d.description }}</span>
          </button>
        </li>
      </ul>
      <p v-if="drivers.length && !types.length" class="text-sm text-ink-400">
        Nothing matches “{{ search }}”. Devices with a web API may work with HTTP / REST, and others
        through Bitfocus Companion.
      </p>
    </section>

    <footer
      class="sticky bottom-0 -mx-6 flex items-center justify-between gap-3 border-t border-ink-800 bg-ink-950 px-6 py-4"
    >
      <button
        type="button"
        class="h-11 rounded-lg px-4 font-semibold text-ink-300 hover:bg-ink-800"
        :disabled="busy"
        @click="attempt(() => goToSetupStep('site'))"
      >
        Back
      </button>
      <p v-if="error" class="min-w-0 flex-1 text-sm text-live" role="alert">{{ error }}</p>
      <button
        type="button"
        class="h-11 rounded-lg px-6 font-semibold disabled:opacity-50"
        :class="devices.length ? 'bg-accent text-ink-950' : 'bg-ink-700'"
        :disabled="busy"
        @click="attempt(() => goToSetupStep('dashboard'))"
      >
        {{ devices.length ? 'Continue' : 'Skip for now' }}
      </button>
    </footer>

    <DeviceDialog
      v-model:open="open"
      :drivers="drivers"
      :device="editing"
      :preset="preset"
      @saved="load"
    />
  </div>
</template>
