<script setup lang="ts">
/**
 * What locks a panel, and its PIN. Nothing is chosen for the admin: a new panel is only adopted
 * once they have picked what locks it, or that nothing does.
 */
import { DEFAULT_RELOCK_MINUTES, MAX_RELOCK_MINUTES, slugify } from '@enlighten/core';
import { computed, onMounted, ref, watch } from 'vue';
import { api, type PanelLockInput } from '../../lib/api.ts';
import { live, subscribe } from '../../lib/live.ts';
import { findLockSource, loadLockSources, type LockSource } from '../../lib/panel-lock.ts';
import TextField from '../ui/TextField.vue';

const props = defineProps<{ hasPin?: boolean | undefined; errors?: Record<string, string> }>();
/** Undefined until something is chosen. */
const model = defineModel<PanelLockInput | undefined>({ required: true });

const NEVER = 'never';
const NEW = 'new';

const sources = ref<LockSource[]>([]);
const loadError = ref(false);
async function load() {
  try {
    sources.value = await loadLockSources();
    loadError.value = false;
  } catch {
    loadError.value = true;
  }
}
onMounted(load);

const variables = computed(() => sources.value.filter((s) => s.device === undefined));
/** Everything else that is on or off, or one of a few choices, by device. */
const others = computed(() => {
  const groups = new Map<string, LockSource[]>();
  for (const s of sources.value) {
    if (s.device !== undefined) groups.set(s.device, [...(groups.get(s.device) ?? []), s]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
});

const chosen = computed(() => {
  const when = model.value?.when;
  return when ? findLockSource(sources.value, when.entity) : undefined;
});

/** Making a variable to lock by, without leaving the form. */
const making = ref(false);
/** What to go back to if no variable is made. */
let before: PanelLockInput | undefined;
const newName = ref('Panels locked');
const makeError = ref<string>();

const selected = computed(() => {
  if (making.value) return NEW;
  if (!model.value) return '';
  if (!model.value.when) return NEVER;
  return chosen.value?.ref ?? model.value.when.entity;
});

function set(patch: Partial<PanelLockInput>) {
  model.value = {
    when: null,
    relockMinutes: DEFAULT_RELOCK_MINUTES,
    ...model.value,
    ...patch,
  };
}

function choose(value: string) {
  if (value === NEW) {
    before = model.value;
    model.value = undefined;
    making.value = true;
    return;
  }
  if (making.value) stopMaking();
  if (value === NEVER) return set({ when: null });
  const byOption = sources.value.find((s) => s.ref === value)?.byOption;
  set({ when: { entity: value, is: byOption ? '' : true } });
}
function stopMaking() {
  making.value = false;
  model.value = before;
}

async function make() {
  makeError.value = undefined;
  const name = newName.value.trim();
  const id = slugify(name)
    .replace(/-/g, '_')
    .replace(/^[^a-z]+/, '');
  try {
    const { entityId } = await api.createVariable({ id, name, type: 'boolean' });
    await load();
    const made = sources.value.find((s) => s.entityId === entityId);
    if (!made) throw new Error('The variable was made; choose it from the list.');
    choose(made.ref);
  } catch (error) {
    makeError.value = error instanceof Error ? error.message : String(error);
  }
}

// A variable's options are in its definition; another entity's only in its state.
watch(chosen, (s) => s?.byOption && !s.options && subscribe([s.entityId]), { immediate: true });
const byOption = computed(
  () => chosen.value?.byOption ?? typeof model.value?.when?.is === 'string',
);
const options = computed(() => {
  const s = chosen.value;
  const list = s?.options
    ? s.options.map((o) => ({ id: o, label: o }))
    : ((s && live.entities.get(s.entityId)?.state['source-select']?.options) ?? []);
  const is = model.value?.when?.is;
  // One that is gone stays visible until another is chosen.
  if (typeof is === 'string' && is && !list.some((o) => o.id === is)) {
    return [...list, { id: is, label: is }];
  }
  return list;
});
function setState(value: string) {
  const when = model.value?.when;
  if (when) set({ when: { ...when, is: byOption.value ? value : value === 'on' } });
}

// --- PIN ------------------------------------------------------------------------------------

const willHavePin = computed(() =>
  model.value?.pin === undefined ? props.hasPin === true : !!model.value.pin,
);
function setPin(value: string) {
  const { pin: _pin, ...rest } = model.value!;
  model.value = value ? { ...rest, pin: value } : rest;
}

const TIMES = [5, 15, 30, 60, 120];
const times = computed(() => {
  const now = model.value?.relockMinutes;
  return now && now <= MAX_RELOCK_MINUTES && !TIMES.includes(now)
    ? [...TIMES, now].sort((a, b) => a - b)
    : TIMES;
});
const timeName = (minutes: number) =>
  minutes % 60 === 0
    ? `${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'}`
    : `${minutes} minutes`;

const inputClass =
  'h-11 w-full rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent';
</script>

<template>
  <fieldset class="flex flex-col gap-4">
    <legend class="sr-only">Lock</legend>
    <label class="flex flex-col gap-1.5">
      <span class="text-sm text-ink-300">Lock this panel by</span>
      <select
        :class="inputClass"
        :value="selected"
        required
        @change="choose(($event.target as HTMLSelectElement).value)"
      >
        <option value="" disabled>Choose…</option>
        <option :value="NEVER">Never</option>
        <optgroup label="Variables">
          <option v-for="s in variables" :key="s.ref" :value="s.ref">{{ s.name }}</option>
          <option :value="NEW">New variable…</option>
        </optgroup>
        <optgroup v-for="[device, list] in others" :key="device" :label="device">
          <option v-for="s in list" :key="s.ref" :value="s.ref">{{ s.name }}</option>
        </optgroup>
        <option v-if="model?.when && !chosen" :value="model.when.entity">
          {{ model.when.entity }}{{ sources.length ? ' (not found)' : '' }}
        </option>
      </select>
      <span v-if="loadError" class="text-sm text-live">Couldn’t load what can lock it.</span>
      <span v-else-if="errors?.lock" class="text-sm text-live">{{ errors.lock }}</span>
      <span v-else-if="selected === NEVER" class="text-sm text-ink-400">
        For a panel only the crew can reach, such as one in a sound booth.
      </span>
      <span v-else class="text-sm text-ink-400">
        Panels that go by the same variable lock together.
      </span>
    </label>

    <div v-if="making" class="flex flex-col gap-3 rounded-lg bg-ink-800 p-3">
      <TextField
        v-model="newName"
        label="Name of the variable"
        hint="It starts off. Change it from a dashboard, an automation or Admin › Variables."
        :error="makeError"
        @keydown.enter.prevent="make"
      />
      <div class="flex justify-end gap-2">
        <button
          type="button"
          class="h-11 rounded-lg bg-ink-700 px-4 font-semibold"
          @click="stopMaking"
        >
          Cancel
        </button>
        <button
          type="button"
          class="h-11 rounded-lg bg-ink-600 px-4 font-semibold disabled:opacity-50"
          :disabled="!newName.trim()"
          @click="make"
        >
          Add variable
        </button>
      </div>
    </div>

    <template v-else-if="model">
      <label v-if="model.when" class="flex flex-col gap-1.5">
        <span class="text-sm text-ink-300">Locked while it is</span>
        <select
          :class="inputClass"
          :value="byOption ? model.when.is : model.when.is ? 'on' : 'off'"
          required
          @change="setState(($event.target as HTMLSelectElement).value)"
        >
          <template v-if="byOption">
            <option value="" disabled>Choose…</option>
            <option v-for="o in options" :key="o.id" :value="o.id">{{ o.label }}</option>
          </template>
          <template v-else>
            <option value="on">On</option>
            <option value="off">Off</option>
          </template>
        </select>
      </label>

      <div class="flex flex-col gap-1.5">
        <TextField
          :model-value="model.pin ?? ''"
          label="Unlock PIN (optional)"
          :placeholder="hasPin && model.pin !== null ? 'Unchanged' : '4 to 8 digits'"
          autocomplete="off"
          pin
          :error="errors?.pin"
          :hint="
            model.when
              ? willHavePin
                ? 'Opens this panel only. It doesn’t change what locked it.'
                : 'Without a PIN, the panel stays locked until that changes.'
              : 'With a PIN, its dashboards can show a Lock button that covers the screen.'
          "
          @update:model-value="setPin(String($event ?? ''))"
        />
        <button
          v-if="hasPin && model.pin === undefined"
          type="button"
          class="h-11 self-start rounded-lg px-3 text-sm text-ink-300 hover:bg-ink-700 hover:text-live"
          @click="set({ pin: null })"
        >
          Remove PIN
        </button>
      </div>

      <label v-if="model.when && willHavePin" class="flex flex-col gap-1.5">
        <span class="text-sm text-ink-300">The PIN unlocks it for</span>
        <select
          :class="inputClass"
          :value="model.relockMinutes ?? ''"
          @change="
            set({ relockMinutes: Number(($event.target as HTMLSelectElement).value) || null })
          "
        >
          <option v-for="minutes in times" :key="minutes" :value="minutes">
            {{ timeName(minutes) }}
          </option>
          <option value="">Until it next locks</option>
        </select>
      </label>
    </template>
  </fieldset>
</template>
