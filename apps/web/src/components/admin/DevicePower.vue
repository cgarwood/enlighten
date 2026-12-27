<script setup lang="ts">
/**
 * What powers a device: outlets and plugs that must be on for it to run. While one is off the
 * device is shown as off rather than as a problem.
 */
import type { EntityListing } from '@enlighten/core';
import { computed, onMounted, ref } from 'vue';
import { api, type DevicePowerSettings } from '../../lib/api.ts';

const props = defineProps<{ deviceId?: string | undefined; error?: string | undefined }>();
const model = defineModel<DevicePowerSettings>({ required: true });

const DEFAULT_STARTUP = 120;
const MAX_STARTUP = 3600;

const entities = ref<EntityListing[]>([]);
const loadError = ref(false);
onMounted(async () => {
  try {
    entities.value = (await api.entities()).entities;
  } catch {
    loadError.value = true;
  }
});

const refOf = (e: EntityListing) => `${e.deviceId}/${e.key}`;
const nameOf = (e: EntityListing) => e.name ?? e.driverName ?? e.key;

/** What can be on or off and isn't chosen yet, by device. */
const choices = computed(() => {
  const groups = new Map<string, { label: string; entities: EntityListing[] }>();
  for (const e of entities.value) {
    if (e.deviceId === props.deviceId || model.value.poweredBy.includes(refOf(e))) continue;
    if (!e.capabilities.includes('power') && !e.capabilities.includes('switch')) continue;
    const group = groups.get(e.deviceId) ?? { label: e.deviceLabel, entities: [] };
    group.entities.push(e);
    groups.set(e.deviceId, group);
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
});

const chosen = computed(() =>
  model.value.poweredBy.map((id) => {
    const found = entities.value.find((e) => refOf(e) === id);
    return { id, name: found ? `${nameOf(found)} · ${found.deviceLabel}` : id };
  }),
);

function set(patch: Partial<DevicePowerSettings>) {
  model.value = { ...model.value, ...patch };
}
function add(event: Event) {
  const select = event.target as HTMLSelectElement;
  if (select.value) set({ poweredBy: [...model.value.poweredBy, select.value] });
  select.value = '';
}
function setStartup(event: Event) {
  const input = event.target as HTMLInputElement;
  const seconds = input.value === '' ? null : Math.round(Number(input.value));
  set({ startupSeconds: seconds === null ? null : Math.min(MAX_STARTUP, Math.max(0, seconds)) });
}

const inputClass =
  'h-11 rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent';
</script>

<template>
  <fieldset class="flex flex-col gap-4 border-t border-ink-700 pt-4">
    <legend class="sr-only">Power</legend>
    <div class="flex flex-col gap-1.5">
      <span class="text-sm text-ink-300">Powered by</span>
      <ul v-if="chosen.length" class="flex flex-col gap-1.5">
        <li
          v-for="source in chosen"
          :key="source.id"
          class="flex items-center gap-2 rounded-lg bg-ink-800 pl-3"
        >
          <span class="min-w-0 flex-1 truncate">{{ source.name }}</span>
          <button
            type="button"
            class="h-11 rounded-lg px-3 text-sm text-ink-300 transition hover:bg-ink-700 hover:text-live"
            :aria-label="`Remove ${source.name}`"
            @click="set({ poweredBy: model.poweredBy.filter((id) => id !== source.id) })"
          >
            Remove
          </button>
        </li>
      </ul>
      <select :class="inputClass" aria-label="Powered by" @change="add">
        <option value="">
          {{ chosen.length ? 'Add another…' : 'Nothing Enlighten controls' }}
        </option>
        <optgroup v-for="group in choices" :key="group.label" :label="group.label">
          <option v-for="e in group.entities" :key="refOf(e)" :value="refOf(e)">
            {{ nameOf(e) }}
          </option>
        </optgroup>
      </select>
      <span v-if="error" class="text-sm text-live">{{ error }}</span>
      <span v-else-if="loadError" class="text-sm text-live">Couldn’t load what can power it.</span>
      <span v-else class="text-sm text-ink-400">
        {{
          chosen.length > 1
            ? 'While any of these is off, this device is shown as off, not as a problem.'
            : 'An outlet or smart plug. While it is off, this device is shown as off, not as a problem.'
        }}
      </span>
    </div>
    <label v-if="chosen.length" class="flex flex-col gap-1.5">
      <span class="text-sm text-ink-300">Start-up time (seconds)</span>
      <input
        type="number"
        min="0"
        :max="MAX_STARTUP"
        :placeholder="String(DEFAULT_STARTUP)"
        :value="model.startupSeconds ?? ''"
        :class="inputClass"
        @change="setStartup"
      />
      <span class="text-sm text-ink-400">
        How long it may take to connect after its power comes on.
      </span>
    </label>
    <label class="flex items-start gap-3">
      <input
        type="checkbox"
        class="mt-0.5 h-5 w-5 shrink-0 accent-accent"
        :checked="model.mayBeOff"
        @change="set({ mayBeOff: ($event.target as HTMLInputElement).checked })"
      />
      <span class="flex flex-col gap-0.5">
        <span>May be off</span>
        <span class="text-sm text-ink-400">
          For something people switch off themselves. When it can’t be reached, that isn’t a
          problem.
        </span>
      </span>
    </label>
  </fieldset>
</template>
