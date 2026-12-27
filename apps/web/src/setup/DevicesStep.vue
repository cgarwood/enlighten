<script setup lang="ts">
/** First run, step 3: the equipment to control, or simulated devices to try things with. */
import { computed, onMounted, ref } from 'vue';
import DeviceDialog, { type DevicePreset } from '../components/admin/DeviceDialog.vue';
import DeviceStatusChip from '../components/admin/DeviceStatusChip.vue';
import DiscoveredDevices from '../components/admin/DiscoveredDevices.vue';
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

const open = ref(false);
const editing = ref<DeviceInfo>();
const preset = ref<DevicePreset>();

/** `found` is what is known of one on the network; without it, its type is chosen first. */
function add(found?: DevicePreset) {
  editing.value = undefined;
  preset.value = found;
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
        Add some of your equipment to get started. We'll automatically discover what we can, or you
        can add devices manually.
      </p>
    </header>

    <p v-if="loadError" class="text-live" role="alert">{{ loadError }}</p>

    <DiscoveredDevices :devices="devices" setup @add="add" @updated="load" />

    <section v-if="devices.length" class="flex flex-col gap-2">
      <h2 class="text-sm font-medium text-ink-300">Added</h2>
      <ul class="divide-y divide-ink-700 rounded-xl border border-ink-700 bg-ink-900">
        <li
          v-for="device in devices"
          :key="device.id"
          class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3"
        >
          <div class="min-w-40 flex-1">
            <div class="truncate font-semibold">{{ device.label }}</div>
            <div class="text-sm text-ink-400">
              {{ statusOf(device).message ?? device.driverName }}
            </div>
          </div>
          <DeviceStatusChip
            :status="statusOf(device).status"
            :condition="statusOf(device).condition"
          />
          <button
            type="button"
            class="h-11 rounded-lg px-3 text-sm text-ink-300 transition enabled:hover:bg-ink-700"
            :aria-label="`Edit ${device.label}`"
            @click="edit(device)"
          >
            Edit
          </button>
          <button
            type="button"
            class="h-11 rounded-lg px-3 text-sm text-ink-300 transition enabled:hover:bg-ink-700 enabled:hover:text-live"
            :aria-label="`Remove ${device.label}`"
            :disabled="busy"
            @click="remove(device)"
          >
            Remove
          </button>
        </li>
      </ul>
    </section>

    <section class="mt-2 flex flex-col gap-4" aria-labelledby="add-manually">
      <div class="flex items-center gap-4">
        <h2 id="add-manually" class="text-sm font-medium text-ink-300">Or add manually</h2>
        <span class="h-px flex-1 bg-ink-700" />
      </div>
      <!-- The button's `after` covers the whole box, so a tap anywhere in it counts. -->
      <div
        class="relative flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-ink-600 px-4 py-3 transition hover:border-accent"
      >
        <div class="min-w-60 flex-1">
          <h3 class="font-semibold">Select your device</h3>
          <p class="text-sm text-ink-400">Choose from a list of devices Enlighten supports.</p>
        </div>
        <button
          type="button"
          class="h-11 rounded-lg bg-ink-700 transition enabled:hover:bg-ink-600 px-4 font-semibold after:absolute after:inset-0"
          @click="add()"
        >
          Add device
        </button>
      </div>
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
        class="h-11 rounded-lg bg-ink-700 transition enabled:hover:bg-ink-600 px-4 font-semibold disabled:opacity-50"
        :disabled="busy"
        @click="addSimulated"
      >
        Add simulated devices
      </button>
    </section>

    <footer
      class="sticky bottom-0 -mx-6 -mb-6 flex items-center justify-between gap-3 rounded-b-2xl border-t border-ink-700 bg-ink-850 px-6 py-4 sm:-mx-8 sm:-mb-8 sm:px-8"
    >
      <button
        type="button"
        class="-ml-4 h-11 rounded-lg px-4 font-semibold text-ink-300 transition enabled:hover:bg-ink-700"
        :disabled="busy"
        @click="attempt(() => goToSetupStep('site'))"
      >
        Back
      </button>
      <p v-if="error" class="min-w-0 flex-1 text-sm text-live" role="alert">{{ error }}</p>
      <button
        type="button"
        class="h-11 rounded-lg px-6 font-semibold transition disabled:opacity-50"
        :class="
          devices.length
            ? 'bg-accent text-ink-950 enabled:hover:brightness-110'
            : 'bg-ink-700 enabled:hover:bg-ink-600'
        "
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
