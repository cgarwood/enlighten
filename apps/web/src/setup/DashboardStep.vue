<script setup lang="ts">
/** First run, last step: a first dashboard, with controls for the devices or empty. */
import { slugify } from '@enlighten/core';
import type { RawValue } from '@enlighten/core/dashboard';
import { computed, onMounted, ref, watch } from 'vue';
import TextField from '../components/ui/TextField.vue';
import { editorApi, type EntityInfo } from '../editor/api.ts';
import { goToSetupStep } from '../lib/auth.ts';
import { live } from '../lib/live.ts';
import { useRooms } from '../lib/rooms.ts';
import { blankPage, starterPages } from './starter.ts';

/** Enlighten's own entities (the service lock, automations) are no one's equipment. */
const SYSTEM_DEVICE_ID = 'enlighten';

const emit = defineEmits<{ done: [dashboard: { id: string; title: string; blank: boolean }] }>();

const rooms = useRooms();
const title = ref('');
const start = ref<'starter' | 'blank'>('starter');
const entities = ref<EntityInfo[]>();
const left = ref(new Set<string>());
const error = ref<string>();
const busy = ref(false);

async function loadEntities() {
  try {
    entities.value = (await editorApi.entities()).filter((e) => e.device !== SYSTEM_DEVICE_ID);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(async () => {
  await Promise.all([loadEntities(), rooms.reload()]);
  title.value ||= rooms.list[0]?.name ?? '';
});
// A device just added may still be connecting; its entities come when it has.
watch(() => [...live.devices.entries()].map(([id, s]) => `${id}:${s.status}`).join(), loadEntities);

/** Devices that a page can be made for. */
const devices = computed(() => {
  const names = new Map((entities.value ?? []).map((e) => [e.device, e.deviceLabel]));
  return [...names]
    .map(([id, label]) => ({
      id,
      label,
      controls: starterPages(entities.value!.filter((e) => e.device === id)).flatMap(
        (p) => p.widgets as RawValue[],
      ).length,
    }))
    .filter((d) => d.controls > 0);
});
const mode = computed(() => (devices.value.length ? start.value : 'blank'));
const pages = computed(() =>
  mode.value === 'blank'
    ? [blankPage()]
    : starterPages(entities.value!.filter((e) => !left.value.has(e.device))),
);

function toggle(id: string) {
  const next = new Set(left.value);
  if (!next.delete(id)) next.add(id);
  left.value = next;
}

async function run(work: () => Promise<void>) {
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

const create = () =>
  run(async () => {
    const name = title.value.trim();
    const { dashboards, files } = await editorApi.workspace();
    const base = slugify(name) === 'unnamed' ? 'main' : slugify(name);
    let id = base;
    for (let n = 2; dashboards[id] || files[`${id}/dashboard.yaml`]; n++) id = `${base}-${n}`;
    const room = rooms.list[0]?.id;
    const value: RawValue = {
      title: name,
      ...(room ? { room } : {}),
      access: { panels: 'all', technicians: 'all' },
      pages: pages.value,
    };
    await editorApi.saveDraft(id, { [`${id}/dashboard.yaml`]: { base: null, value } });
    const result = await editorApi.publish(id);
    if (!result.ok) {
      throw new Error(
        result.reason === 'invalid'
          ? result.issues.map((i) => i.message).join('; ')
          : 'The dashboard could not be saved. Try another name.',
      );
    }
    const blank = mode.value === 'blank';
    // First, because finishing takes this step off the page.
    emit('done', { id, title: name, blank });
    await goToSetupStep(null);
  });
const skip = () => run(() => goToSetupStep(null));
</script>

<template>
  <form class="flex flex-col gap-6" @submit.prevent="create">
    <header class="flex flex-col gap-2">
      <h1 class="text-2xl font-semibold">Make your first dashboard</h1>
      <p class="text-ink-300">
        Dashboards are how people interact with your equipment. We'll create a basic starter
        dashboard, or you can start from scratch in the visual editor.
      </p>
    </header>

    <div class="max-w-md">
      <TextField v-model="title" label="Name" placeholder="Main auditorium" required />
    </div>

    <fieldset v-if="devices.length" class="flex flex-col gap-3">
      <legend class="mb-2 text-sm text-ink-300">Start with</legend>
      <label
        class="flex cursor-pointer items-start gap-3 rounded-xl border bg-ink-900 px-4 py-3"
        :class="start === 'starter' ? 'border-accent' : 'border-ink-700'"
      >
        <input
          v-model="start"
          type="radio"
          value="starter"
          class="mt-1 h-4 w-4 accent-[var(--color-accent)]"
        />
        <span>
          <span class="block font-semibold">Controls for my devices</span>
          <span class="block text-sm text-ink-400">
            A page for each device, with its main controls already on it.
          </span>
        </span>
      </label>
      <ul v-if="start === 'starter'" class="ml-11 flex flex-col">
        <li v-for="d in devices" :key="d.id">
          <label class="flex min-h-11 cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              class="h-5 w-5 accent-[var(--color-accent)]"
              :checked="!left.has(d.id)"
              @change="toggle(d.id)"
            />
            <span>{{ d.label }}</span>
            <span class="text-sm text-ink-400">
              {{ d.controls }} control{{ d.controls === 1 ? '' : 's' }}
            </span>
          </label>
        </li>
      </ul>
      <label
        class="flex cursor-pointer items-start gap-3 rounded-xl border bg-ink-900 px-4 py-3"
        :class="start === 'blank' ? 'border-accent' : 'border-ink-700'"
      >
        <input
          v-model="start"
          type="radio"
          value="blank"
          class="mt-1 h-4 w-4 accent-[var(--color-accent)]"
        />
        <span>
          <span class="block font-semibold">An empty page</span>
          <span class="block text-sm text-ink-400">Lay it out yourself in the visual editor.</span>
        </span>
      </label>
    </fieldset>
    <p v-else-if="entities" class="text-sm text-ink-400">
      No connected device has controls to add yet, so this starts as an empty page.
    </p>

    <footer
      class="sticky bottom-0 -mx-6 -mb-6 flex items-center gap-3 rounded-b-2xl border-t border-ink-700 bg-ink-850 px-6 py-4 sm:-mx-8 sm:-mb-8 sm:px-8"
    >
      <button
        type="button"
        class="-ml-4 h-11 rounded-lg px-4 font-semibold text-ink-300 transition enabled:hover:bg-ink-700"
        :disabled="busy"
        @click="run(() => goToSetupStep('devices'))"
      >
        Back
      </button>
      <p class="min-w-0 flex-1 text-sm text-live" role="alert">{{ error }}</p>
      <button
        type="button"
        class="h-11 rounded-lg px-4 font-semibold text-ink-300 transition enabled:hover:bg-ink-700"
        :disabled="busy"
        @click="skip"
      >
        Skip for now
      </button>
      <button
        type="submit"
        class="h-11 rounded-lg bg-accent transition enabled:hover:brightness-110 px-6 font-semibold text-ink-950 disabled:opacity-50"
        :disabled="busy || !entities || !title.trim() || !pages.length"
      >
        Create dashboard
      </button>
    </footer>
  </form>
</template>
