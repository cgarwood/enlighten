<script setup lang="ts">
/**
 * The form that adds a device or changes one. A new one starts with choosing its type, unless
 * `preset` says it, and perhaps a name and settings already known, e.g. the address of one found on the network.
 */
import {
  defaultConfig,
  slugify,
  type ConfigField,
  type DeviceConfig,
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
} from 'reka-ui';
import { computed, nextTick, ref, watch } from 'vue';
import { ApiError, api, type DeviceInfo, type DevicePowerSettings } from '../../lib/api.ts';
import { live } from '../../lib/live.ts';
import { useRooms } from '../../lib/rooms.ts';
import ConfigForm from './ConfigForm.vue';
import DevicePower from './DevicePower.vue';
import DeviceTypePicker from './DeviceTypePicker.vue';
import RoomZoneSelect from './RoomZoneSelect.vue';
import SignInPanel from './SignInPanel.vue';

export interface DevicePreset {
  driverId: string;
  label?: string;
  config?: DeviceConfig;
}

const props = defineProps<{
  drivers: DriverManifest[];
  /** The device to change; without it the form adds one. */
  device?: DeviceInfo | undefined;
  preset?: DevicePreset | undefined;
}>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ saved: [] }>();

const rooms = useRooms();
const status = computed(
  () => props.device && (live.devices.get(props.device.id) ?? { status: props.device.status }),
);
/** Only asked when there is a choice: with one room and no zones, a new device is in it. */
const choosesPlace = computed(
  () =>
    rooms.list.length > 1 ||
    rooms.list.some((r) => r.zones.length > 0) ||
    (rooms.list.length > 0 && props.device !== undefined),
);
const buttonClass = 'h-11 rounded-lg px-4 font-semibold';

const driverId = ref('');
const label = ref('');
const config = ref<DeviceConfig>({});
const secrets = ref<Record<string, string>>({});
/** The room and zone picked in the form. */
const place = ref<{ room: string | null; zone: string | null }>({ room: null, zone: null });
const power = ref<DevicePowerSettings>(powerOf(undefined));
const errors = ref<Record<string, string>>({});
const formError = ref<string>();
const saving = ref(false);

const renaming = computed(
  () =>
    props.device !== undefined &&
    label.value.trim() !== '' &&
    slugify(label.value) !== slugify(props.device.label),
);

const driver = computed(() => props.drivers.find((d) => d.id === driverId.value));
/** Nothing is chosen yet: the list of types takes the place of the form. */
const choosing = computed(() => !props.device && !driverId.value);

const nameInput = ref<HTMLInputElement>();
async function choose(id: string) {
  driverId.value = id;
  resetForm();
  await nextTick();
  nameInput.value?.focus();
}

/** The settings form; undefined while a driver that makes its own is being asked for it. */
const fields = ref<ConfigField[]>();
const fieldsError = ref<string>();
/** Increases on every load, so that a slow answer can't fill in another driver's form. */
let fieldsLoad = 0;

async function loadFields() {
  const load = ++fieldsLoad;
  const device = props.device;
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
  if (!device) {
    const preset = props.preset?.driverId === type?.id ? props.preset?.config : undefined;
    config.value = { ...defaultConfig(fields.value ?? []).config, ...preset };
  }
}

function powerOf(device: DeviceInfo | undefined): DevicePowerSettings {
  return {
    poweredBy: [...(device?.poweredBy ?? [])],
    startupSeconds: device?.startupSeconds ?? null,
    mayBeOff: device?.mayBeOff ?? false,
  };
}

/** Fill the form in each time it opens. */
function start() {
  const { device, preset } = props;
  driverId.value = device?.driverId ?? preset?.driverId ?? '';
  label.value = device?.label ?? preset?.label ?? '';
  place.value = device
    ? { room: device.room ?? null, zone: device.zone ?? null }
    : // With one room, a new device is surely in it.
      { room: rooms.list.length === 1 ? rooms.list[0]!.id : null, zone: null };
  power.value = powerOf(device);
  resetForm();
  if (device) config.value = { ...device.config };
}
watch(open, (now) => now && start(), { immediate: true });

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
    if (props.device) {
      const before = props.device.config;
      // Only what was changed here, so as not to undo what the driver changed meanwhile.
      const changed = Object.fromEntries(
        Object.entries(config.value).filter(([id, value]) => value !== before[id]),
      );
      const moved =
        (props.device.room ?? null) !== place.value.room ||
        (props.device.zone ?? null) !== place.value.zone;
      await api.updateDevice(props.device.id, {
        label: label.value,
        ...(moved ? place.value : {}),
        ...(JSON.stringify(power.value) === JSON.stringify(powerOf(props.device))
          ? {}
          : power.value),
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
        ...power.value,
      });
    }
    open.value = false;
    emit('saved');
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
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-40 bg-black/60" />
      <DialogContent
        class="fixed left-1/2 top-1/2 z-50 max-h-[90vh] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-ink-700 bg-ink-850 p-6"
        :class="choosing ? 'w-[min(48rem,92vw)]' : 'w-[min(40rem,92vw)]'"
      >
        <DialogTitle class="text-xl font-semibold">
          {{ device ? `Edit ${device.label}` : choosing ? 'Add a device' : `Add ${driver?.name}` }}
        </DialogTitle>
        <DialogDescription class="mb-5 text-sm text-ink-400">
          {{ choosing ? 'What do you want to control?' : driver?.description }}
        </DialogDescription>

        <DeviceTypePicker v-if="choosing" :drivers="drivers" @choose="choose" />
        <form v-else class="flex flex-col gap-4" @submit.prevent="save">
          <label class="flex flex-col gap-1.5">
            <span class="text-sm text-ink-300">Name</span>
            <input
              ref="nameInput"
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
          <label v-if="choosesPlace" class="flex flex-col gap-1.5">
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
            :secrets-set="device?.secretsSet ?? []"
            :device-id="device?.id"
          />
          <div v-else-if="fieldsError" class="flex items-center gap-4">
            <p class="min-w-0 flex-1 text-sm text-live">{{ fieldsError }}</p>
            <button
              type="button"
              :class="[buttonClass, 'bg-ink-700 transition enabled:hover:bg-ink-600']"
              @click="loadFields"
            >
              Try again
            </button>
          </div>
          <p v-else class="text-sm text-ink-400">Loading the settings…</p>
          <SignInPanel
            v-if="driver?.signIn && fields"
            :device="device"
            :label="driver.signIn.label"
            :help="driver.signIn.help"
            :status="status"
            @signed-in="emit('saved')"
          />
          <DevicePower v-model="power" :device-id="device?.id" :error="errors.poweredBy" />
          <p v-if="formError" class="text-sm text-live">{{ formError }}</p>
          <div class="mt-2 flex justify-end gap-2">
            <button
              v-if="!device && !preset"
              type="button"
              :class="[
                buttonClass,
                '-ml-4 mr-auto text-ink-300 transition enabled:hover:bg-ink-700',
              ]"
              @click="driverId = ''"
            >
              Back
            </button>
            <DialogClose :class="[buttonClass, 'bg-ink-700 transition enabled:hover:bg-ink-600']"
              >Cancel</DialogClose
            >
            <button
              type="submit"
              :class="[
                buttonClass,
                'bg-accent text-ink-950 transition enabled:hover:brightness-110 disabled:opacity-50',
              ]"
              :disabled="saving || !driver || (!device && !fields)"
            >
              {{ device ? 'Save' : 'Add' }}
            </button>
          </div>
        </form>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
