<script setup lang="ts">
/** A bare admin page: list, add, edit, enable/disable and remove devices. */
import {
  defaultConfig,
  type DeviceConfig,
  type DeviceStatus,
  type DriverManifest,
} from '@enlighten/core';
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
import { computed, onMounted, ref, watch } from 'vue';
import ConfigForm from '../components/admin/ConfigForm.vue';
import { ApiError, api, type DeviceInfo } from '../lib/api.ts';
import { live } from '../lib/live.ts';

const drivers = ref<DriverManifest[]>([]);
const devices = ref<DeviceInfo[]>([]);
const loadError = ref<string>();

async function load() {
  try {
    [drivers.value, devices.value] = await Promise.all([api.drivers(), api.devices()]);
    loadError.value = undefined;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error);
  }
}
onMounted(load);
// Refresh entity counts whenever any device's status changes.
watch(() => [...live.devices.entries()].map(([id, s]) => `${id}:${s.status}`).join(), load);
// Statuses may have changed while the connection was lost.
watch(
  () => live.connection,
  (now, before) => {
    if (now === 'connected' && before === 'disconnected') void load();
  },
);

/** Live status from the WebSocket, falling back to what the list loaded with. */
function statusOf(device: DeviceInfo): { status: DeviceStatus; message?: string } {
  const current = live.devices.get(device.id);
  if (current) return current;
  return device.statusMessage === undefined
    ? { status: device.status }
    : { status: device.status, message: device.statusMessage };
}

const STATUS: Record<DeviceStatus, { label: string; tone: string }> = {
  ok: { label: 'Connected', tone: 'bg-cue/15 text-cue' },
  connecting: { label: 'Connecting', tone: 'bg-pending/15 text-pending' },
  disconnected: { label: 'Disconnected', tone: 'bg-live/15 text-live' },
  connection_failure: { label: 'Cannot connect', tone: 'bg-live/15 text-live' },
  bad_config: { label: 'Config error', tone: 'bg-live/15 text-live' },
  unknown_error: { label: 'Error', tone: 'bg-live/15 text-live' },
  unknown_warning: { label: 'Warning', tone: 'bg-pending/15 text-pending' },
  authentication_failure: { label: 'Login failed', tone: 'bg-live/15 text-live' },
  insufficient_permissions: { label: 'No permission', tone: 'bg-live/15 text-live' },
  disabled: { label: 'Disabled', tone: 'bg-ink-700 text-ink-300' },
};

// --- add / edit dialog ------------------------------------------------------------------------

const open = ref(false);
const editing = ref<DeviceInfo>();
const driverId = ref('');
const label = ref('');
const config = ref<DeviceConfig>({});
const secrets = ref<Record<string, string>>({});
const errors = ref<Record<string, string>>({});
const formError = ref<string>();
const saving = ref(false);

const driver = computed(() => drivers.value.find((d) => d.id === driverId.value));

function startAdd() {
  editing.value = undefined;
  driverId.value = drivers.value[0]?.id ?? '';
  label.value = '';
  resetForm();
  open.value = true;
}

function startEdit(device: DeviceInfo) {
  editing.value = device;
  driverId.value = device.driverId;
  label.value = device.label;
  config.value = { ...device.config };
  secrets.value = {};
  errors.value = {};
  formError.value = undefined;
  open.value = true;
}

function resetForm() {
  config.value = driver.value ? defaultConfig(driver.value.configFields).config : {};
  secrets.value = {};
  errors.value = {};
  formError.value = undefined;
}

async function save() {
  saving.value = true;
  errors.value = {};
  formError.value = undefined;
  // Only secrets that were typed in are sent; blank means "keep the stored value".
  const typedSecrets = Object.fromEntries(
    Object.entries(secrets.value).filter(([, v]) => v !== ''),
  );
  try {
    if (editing.value) {
      await api.updateDevice(editing.value.id, {
        label: label.value,
        config: config.value,
        secrets: typedSecrets,
      });
    } else {
      await api.createDevice({
        driverId: driverId.value,
        label: label.value,
        enabled: true,
        config: config.value,
        secrets: typedSecrets,
      });
    }
    open.value = false;
    await load();
  } catch (error) {
    if (error instanceof ApiError) {
      errors.value = error.fields;
      formError.value = error.message;
    } else {
      formError.value = String(error);
    }
  } finally {
    saving.value = false;
  }
}

async function setEnabled(device: DeviceInfo, enabled: boolean) {
  await api.updateDevice(device.id, { enabled });
  await load();
}

// --- remove -------------------------------------------------------------------------------

const removing = ref<DeviceInfo>();
async function confirmRemove() {
  if (!removing.value) return;
  await api.deleteDevice(removing.value.id);
  removing.value = undefined;
  await load();
}

const buttonClass = 'h-11 rounded-lg px-4 font-semibold';
</script>

<template>
  <main class="mx-auto flex max-w-4xl flex-col gap-6 p-6">
    <header class="flex items-center justify-between">
      <div>
        <h1 class="text-2xl font-semibold">Devices</h1>
        <p class="text-sm text-ink-400">{{ live.site?.name }} · {{ live.room?.name }}</p>
      </div>
      <button type="button" :class="[buttonClass, 'bg-accent text-ink-950']" @click="startAdd">
        Add device
      </button>
    </header>

    <p v-if="loadError" class="text-live">{{ loadError }}</p>

    <ul class="divide-y divide-ink-700 rounded-xl border border-ink-700 bg-ink-850">
      <li v-if="devices.length === 0" class="p-6 text-center text-ink-400">No devices yet.</li>
      <li v-for="device in devices" :key="device.id" class="flex items-center gap-4 p-4">
        <button type="button" class="min-w-0 flex-1 text-left" @click="startEdit(device)">
          <span class="block truncate font-semibold">{{ device.label }}</span>
          <span class="block truncate text-sm text-ink-400">
            {{ device.driverName }} · {{ device.entityCount }} entities
            <template v-if="statusOf(device).message"> · {{ statusOf(device).message }}</template>
          </span>
        </button>
        <span
          class="rounded-full px-2.5 py-1 text-xs font-semibold"
          :class="STATUS[statusOf(device).status].tone"
        >
          {{ STATUS[statusOf(device).status].label }}
        </span>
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
          class="h-11 rounded-lg px-3 text-sm text-ink-300 hover:bg-ink-700 hover:text-live"
          @click="removing = device"
        >
          Remove
        </button>
      </li>
    </ul>

    <!-- Add / edit -->
    <DialogRoot v-model:open="open">
      <DialogPortal>
        <DialogOverlay class="fixed inset-0 bg-black/60" />
        <DialogContent
          class="fixed left-1/2 top-1/2 max-h-[90vh] w-[min(40rem,92vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-ink-700 bg-ink-850 p-6"
        >
          <DialogTitle class="text-xl font-semibold">
            {{ editing ? `Edit ${editing.label}` : 'Add device' }}
          </DialogTitle>
          <DialogDescription class="mb-5 text-sm text-ink-400">
            {{ driver?.description }}
          </DialogDescription>

          <form class="flex flex-col gap-4" @submit.prevent="save">
            <label v-if="!editing" class="flex flex-col gap-1.5">
              <span class="text-sm text-ink-300">Type</span>
              <select
                v-model="driverId"
                class="h-11 rounded-lg border border-ink-600 bg-ink-900 px-3"
                @change="resetForm"
              >
                <option v-for="d in drivers" :key="d.id" :value="d.id">{{ d.name }}</option>
              </select>
            </label>
            <label class="flex flex-col gap-1.5">
              <span class="text-sm text-ink-300">Name</span>
              <input
                v-model="label"
                type="text"
                :placeholder="driver?.name"
                class="h-11 rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent"
              />
            </label>
            <ConfigForm
              v-if="driver"
              v-model:config="config"
              v-model:secrets="secrets"
              :fields="driver.configFields"
              :errors="errors"
              :secrets-set="editing?.secretsSet ?? []"
            />
            <p v-if="formError" class="text-sm text-live">{{ formError }}</p>
            <div class="mt-2 flex justify-end gap-2">
              <DialogClose :class="[buttonClass, 'bg-ink-700']">Cancel</DialogClose>
              <button
                type="submit"
                :class="[buttonClass, 'bg-accent text-ink-950 disabled:opacity-50']"
                :disabled="saving || !driver"
              >
                {{ editing ? 'Save' : 'Add' }}
              </button>
            </div>
          </form>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>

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
          <div class="mt-6 flex justify-end gap-2">
            <DialogClose :class="[buttonClass, 'bg-ink-700']">Cancel</DialogClose>
            <button
              type="button"
              :class="[buttonClass, 'bg-live text-white']"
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
