<script setup lang="ts">
/**
 * A bare admin page: list, add, edit, enable/disable and remove devices, and put each in a room
 * (and zone). The list is grouped by room when there are rooms.
 */
import {
  defaultConfig,
  slugify,
  type ConfigField,
  type DeviceConfig,
  type DeviceStatus,
  type DeviceUse,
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
import RoomZoneSelect from '../components/admin/RoomZoneSelect.vue';
import SignInPanel from '../components/admin/SignInPanel.vue';
import { ApiError, api, type DeviceInfo } from '../lib/api.ts';
import { live } from '../lib/live.ts';
import { useRooms, zoneName } from '../lib/rooms.ts';

const rooms = useRooms();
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
/** The room and zone picked in the form. */
const place = ref<{ room: string | null; zone: string | null }>({ room: null, zone: null });
const errors = ref<Record<string, string>>({});
const formError = ref<string>();
const saving = ref(false);

const renaming = computed(
  () =>
    editing.value !== undefined &&
    label.value.trim() !== '' &&
    slugify(label.value) !== slugify(editing.value.label),
);

const driver = computed(() => drivers.value.find((d) => d.id === driverId.value));

/** The settings form; undefined while a driver that makes its own is being asked for it. */
const fields = ref<ConfigField[]>();
const fieldsError = ref<string>();
/** Increases on every load, so that a slow answer can't fill in another driver's form. */
let fieldsLoad = 0;

async function loadFields() {
  const load = ++fieldsLoad;
  const device = editing.value;
  const type = driver.value;
  fieldsError.value = undefined;
  fields.value = type?.dynamicConfig ? undefined : (type?.configFields ?? []);
  if (type?.dynamicConfig) {
    try {
      const loaded = await (device
        ? api.deviceConfigFields(device.id)
        : api.driverConfigFields(type.id));
      if (load !== fieldsLoad) return;
      fields.value = loaded;
    } catch (error) {
      if (load !== fieldsLoad) return;
      fieldsError.value = error instanceof Error ? error.message : String(error);
      return;
    }
  }
  if (!device) config.value = defaultConfig(fields.value ?? []).config;
}

function startAdd() {
  editing.value = undefined;
  driverId.value = drivers.value[0]?.id ?? '';
  label.value = '';
  // With one room, a new device is surely in it.
  place.value = { room: rooms.list.length === 1 ? rooms.list[0]!.id : null, zone: null };
  resetForm();
  open.value = true;
}

async function startEdit(listed: DeviceInfo) {
  // A driver can change its own settings, which the list wouldn't know.
  await load();
  const device = devices.value.find((d) => d.id === listed.id) ?? listed;
  editing.value = device;
  driverId.value = device.driverId;
  label.value = device.label;
  place.value = { room: device.room ?? null, zone: device.zone ?? null };
  config.value = { ...device.config };
  secrets.value = {};
  errors.value = {};
  formError.value = undefined;
  void loadFields();
  open.value = true;
}

function resetForm() {
  config.value = {};
  secrets.value = {};
  errors.value = {};
  formError.value = undefined;
  void loadFields();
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
      const before = editing.value.config;
      // Only what was changed here, so as not to undo what the driver changed meanwhile.
      const changed = Object.fromEntries(
        Object.entries(config.value).filter(([id, value]) => value !== before[id]),
      );
      const moved =
        (editing.value.room ?? null) !== place.value.room ||
        (editing.value.zone ?? null) !== place.value.zone;
      await api.updateDevice(editing.value.id, {
        label: label.value,
        ...(moved ? place.value : {}),
        // Without its form, only the name can have changed.
        ...(fields.value ? { config: changed, secrets: typedSecrets } : {}),
      });
    } else {
      await api.createDevice({
        driverId: driverId.value,
        label: label.value,
        enabled: true,
        config: config.value,
        secrets: typedSecrets,
        ...place.value,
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
/** What uses the device being removed; undefined while loading, null if that failed. */
const uses = ref<DeviceUse[] | null>();
const USE_KINDS: Record<DeviceUse['kind'], string> = {
  dashboard: 'dashboard',
  automation: 'automation',
  script: 'script',
  scene: 'scene',
  checklist: 'checklist',
  'service-lock': 'rules',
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
          :class="[buttonClass, 'flex items-center text-ink-300 hover:bg-ink-700']"
        >
          Companion modules
        </RouterLink>
        <button type="button" :class="[buttonClass, 'bg-accent text-ink-950']" @click="startAdd">
          Add device
        </button>
      </div>
    </header>

    <p v-if="loadError" class="text-live">{{ loadError }}</p>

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
              <template v-if="statusOf(device).message"> · {{ statusOf(device).message }}</template>
            </span>
          </div>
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
            @click="startRemove(device)"
          >
            Remove
          </button>
        </li>
      </ul>
    </section>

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
              <span v-if="errors.label" class="text-sm text-live">{{ errors.label }}</span>
              <span v-else-if="renaming" class="text-sm text-ink-400">
                Dashboards and automations that use the old name keep working.
              </span>
            </label>
            <label v-if="rooms.list.length" class="flex flex-col gap-1.5">
              <span class="text-sm text-ink-300">Room</span>
              <RoomZoneSelect
                :rooms="rooms.list"
                :room="place.room ?? undefined"
                :zone="place.zone ?? undefined"
                @change="place = $event"
              />
              <span class="text-sm text-ink-400">
                Its entities are in this room too, unless Entities puts one elsewhere. Any room’s
                panels can still control it.
              </span>
            </label>
            <ConfigForm
              v-if="fields"
              v-model:config="config"
              v-model:secrets="secrets"
              :fields="fields"
              :errors="errors"
              :secrets-set="editing?.secretsSet ?? []"
              :device-id="editing?.id"
            />
            <div v-else-if="fieldsError" class="flex items-center gap-4">
              <p class="min-w-0 flex-1 text-sm text-live">{{ fieldsError }}</p>
              <button type="button" :class="[buttonClass, 'bg-ink-700']" @click="loadFields">
                Try again
              </button>
            </div>
            <p v-else class="text-sm text-ink-400">Loading the settings…</p>
            <SignInPanel
              v-if="driver?.signIn && fields"
              :device="editing"
              :label="driver.signIn.label"
              :help="driver.signIn.help"
              :status="editing ? statusOf(editing) : undefined"
              @signed-in="load"
            />
            <p v-if="formError" class="text-sm text-live">{{ formError }}</p>
            <div class="mt-2 flex justify-end gap-2">
              <DialogClose :class="[buttonClass, 'bg-ink-700']">Cancel</DialogClose>
              <button
                type="submit"
                :class="[buttonClass, 'bg-accent text-ink-950 disabled:opacity-50']"
                :disabled="saving || !driver || (!editing && !fields)"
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
