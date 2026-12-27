<script setup lang="ts">
/**
 * A bare admin page: list, add, edit, enable/disable and remove devices, and put each in a room
 * (and zone). The list is grouped by room when there are rooms.
 */
import type { DeviceUse } from '@enlighten/core';
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  SwitchRoot,
  SwitchThumb,
} from 'reka-ui';
import { computed, ref } from 'vue';
import DeviceDialog, { type DevicePreset } from '../components/admin/DeviceDialog.vue';
import DeviceStatusChip from '../components/admin/DeviceStatusChip.vue';
import DiscoveredDevices from '../components/admin/DiscoveredDevices.vue';
import { api, type DeviceInfo } from '../lib/api.ts';
import { useDevices } from '../lib/devices.ts';
import { live } from '../lib/live.ts';
import { useRooms, zoneName } from '../lib/rooms.ts';

const rooms = useRooms();
const { drivers, devices, loadError, load, statusOf } = useDevices();
// --- add / edit dialog ------------------------------------------------------------------------

const open = ref(false);
const editing = ref<DeviceInfo>();
/** What is known of a new device that was found on the network. */
const preset = ref<DevicePreset>();

function startAdd(found?: DevicePreset) {
  editing.value = undefined;
  preset.value = found;
  open.value = true;
}

async function startEdit(listed: DeviceInfo) {
  // A driver can change its own settings, which the list wouldn't know.
  await load();
  editing.value = devices.value.find((d) => d.id === listed.id) ?? listed;
  open.value = true;
}

async function setEnabled(device: DeviceInfo, enabled: boolean) {
  await api.updateDevice(device.id, { enabled });
  await load();
}

// --- remove -------------------------------------------------------------------------------

const removing = ref<DeviceInfo>();
/** What uses the device being removed; undefined while loading, null if that failed. */
const uses = ref<DeviceUse[] | null>();
const USE_KINDS: Record<DeviceUse['kind'], string> = {
  dashboard: 'dashboard',
  automation: 'automation',
  script: 'script',
  scene: 'scene',
  checklist: 'checklist',
  'service-lock': 'rules',
  device: 'device it powers',
};

async function startRemove(device: DeviceInfo) {
  removing.value = device;
  uses.value = undefined;
  const found = await api.deviceUsage(device.id).catch(() => null);
  if (removing.value?.id === device.id) uses.value = found;
}

async function confirmRemove() {
  if (!removing.value) return;
  await api.deleteDevice(removing.value.id);
  removing.value = undefined;
  await load();
}

/** Devices room by room, in the rooms' order, then those in no room. */
const groups = computed(() => {
  const list = rooms.list.map((r) => ({
    id: r.id as string | null,
    title: r.name,
    devices: devices.value.filter((d) => d.room === r.id),
  }));
  const known = new Set(rooms.list.map((r) => r.id));
  list.push({
    id: null,
    title: rooms.list.length ? 'Not in a room' : '',
    devices: devices.value.filter((d) => !d.room || !known.has(d.room)),
  });
  return list.filter((g) => g.devices.length > 0 || (g.id === null && devices.value.length === 0));
});

const buttonClass = 'h-11 rounded-lg px-4 font-semibold';
</script>

<template>
  <main class="mx-auto flex max-w-4xl flex-col gap-6 p-6">
    <header class="flex items-center justify-between">
      <div>
        <h1 class="text-2xl font-semibold">Devices</h1>
        <p class="text-sm text-ink-400">{{ live.site?.name }} · {{ live.room?.name }}</p>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <RouterLink
          to="/admin/modules"
          :class="[buttonClass, 'flex items-center text-ink-300 transition hover:bg-ink-700']"
        >
          Companion modules
        </RouterLink>
        <button
          type="button"
          :class="[buttonClass, 'bg-accent text-ink-950 transition enabled:hover:brightness-110']"
          @click="startAdd()"
        >
          Add device
        </button>
      </div>
    </header>

    <p v-if="loadError" class="text-live">{{ loadError }}</p>

    <DiscoveredDevices :devices="devices" @add="startAdd" @updated="load" />

    <section v-for="group in groups" :key="group.id ?? ''" class="flex flex-col gap-2">
      <h2 v-if="group.title" class="text-sm font-medium text-ink-300">
        {{ group.title }}
        <span class="text-ink-500">· {{ group.devices.length }}</span>
      </h2>
      <ul class="divide-y divide-ink-700 rounded-xl border border-ink-700 bg-ink-850">
        <li v-if="devices.length === 0" class="p-6 text-center text-ink-400">No devices yet.</li>
        <li v-for="device in group.devices" :key="device.id" class="flex items-center gap-4 p-4">
          <div class="min-w-0 flex-1">
            <button type="button" class="block w-full text-left" @click="startEdit(device)">
              <span class="block truncate font-semibold">{{ device.label }}</span>
            </button>
            <span class="block truncate text-sm text-ink-400">
              <template v-if="device.zone">{{ zoneName(rooms.list, device.zone) }} · </template>
              {{ device.driverName }} ·
              <RouterLink
                :to="{ path: '/admin/entities', query: { device: device.id } }"
                class="underline decoration-ink-600 underline-offset-2 hover:text-ink-100"
              >
                {{ device.entityCount }} entities
              </RouterLink>
              <template v-if="statusOf(device).conditionReason ?? statusOf(device).message">
                · {{ statusOf(device).conditionReason ?? statusOf(device).message }}</template
              >
            </span>
          </div>
          <DeviceStatusChip
            :status="statusOf(device).status"
            :condition="statusOf(device).condition"
          />
          <SwitchRoot
            :model-value="device.enabled"
            class="relative h-7 w-12 rounded-full bg-ink-600 transition-colors data-[state=checked]:bg-cue"
            :aria-label="`Enable ${device.label}`"
            @update:model-value="(value: boolean) => setEnabled(device, value)"
          >
            <SwitchThumb
              class="block h-6 w-6 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-[22px]"
            />
          </SwitchRoot>
          <button
            type="button"
            class="h-11 rounded-lg px-3 text-sm text-ink-300 transition enabled:hover:bg-ink-700 enabled:hover:text-live"
            @click="startRemove(device)"
          >
            Remove
          </button>
        </li>
      </ul>
    </section>

    <DeviceDialog
      v-model:open="open"
      :drivers="drivers"
      :device="editing"
      :preset="preset"
      @saved="load"
    />

    <!-- Remove -->
    <DialogRoot
      :open="removing !== undefined"
      @update:open="(value: boolean) => !value && (removing = undefined)"
    >
      <DialogPortal>
        <DialogOverlay class="fixed inset-0 bg-black/60" />
        <DialogContent
          class="fixed left-1/2 top-1/2 w-[min(28rem,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-ink-700 bg-ink-850 p-6"
        >
          <DialogTitle class="text-xl font-semibold">Remove {{ removing?.label }}?</DialogTitle>
          <DialogDescription class="mt-2 text-sm text-ink-300">
            Its entities disappear from every panel. This cannot be undone.
          </DialogDescription>
          <div class="mt-4 text-sm text-ink-300">
            <p v-if="uses === undefined" class="text-ink-400">Checking what uses it…</p>
            <p v-else-if="uses === null" class="text-pending">
              Couldn't check which dashboards and automations use it.
            </p>
            <p v-else-if="uses.length === 0">No dashboard or automation uses it.</p>
            <template v-else>
              <p class="text-pending">These use it, and those parts will stop working:</p>
              <ul class="mt-2 max-h-48 list-disc overflow-y-auto pl-5">
                <li v-for="use in uses" :key="`${use.kind}:${use.name}`">
                  {{ use.name }} <span class="text-ink-400">({{ USE_KINDS[use.kind] }})</span>
                </li>
              </ul>
            </template>
          </div>
          <div class="mt-6 flex justify-end gap-2">
            <DialogClose :class="[buttonClass, 'bg-ink-700 transition enabled:hover:bg-ink-600']"
              >Cancel</DialogClose
            >
            <button
              type="button"
              :class="[buttonClass, 'bg-live text-white transition enabled:hover:brightness-110']"
              @click="confirmRemove"
            >
              Remove
            </button>
          </div>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
  </main>
</template>
