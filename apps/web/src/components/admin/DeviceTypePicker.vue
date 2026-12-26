<script setup lang="ts">
/** Choosing what kind of device to add: by category, or by searching all of them. */
import type { DriverManifest } from '@enlighten/core';
import { computed, ref, watch } from 'vue';
import {
  DRIVER_GROUPS,
  groupsOf,
  searchDrivers,
  type DriverGroup,
} from '../../lib/driver-search.ts';

const props = defineProps<{ drivers: DriverManifest[] }>();
const emit = defineEmits<{ choose: [driverId: string] }>();

const search = ref('');
const group = ref<DriverGroup>();
// A search looks everywhere; a category can narrow it after that.
watch(search, () => (group.value = undefined));

const matches = computed(() => searchDrivers(props.drivers, search.value));
const shown = computed(() => {
  const only = group.value;
  return only ? matches.value.filter((d) => groupsOf(d).includes(only)) : matches.value;
});
/** The categories that have any drivers, with how many match. */
const groups = computed(() => [
  { id: undefined, label: 'All', count: matches.value.length },
  ...DRIVER_GROUPS.filter((g) => props.drivers.some((d) => groupsOf(d).includes(g.id))).map(
    (g) => ({
      ...g,
      count: matches.value.filter((d) => groupsOf(d).includes(g.id)).length,
    }),
  ),
]);

function chooseFirst() {
  const first = shown.value[0];
  if (search.value.trim() && first) emit('choose', first.id);
}
</script>

<template>
  <div class="flex h-[min(34rem,68vh)] flex-col gap-4">
    <input
      v-model="search"
      type="search"
      placeholder="Search by name, maker or kind, e.g. mixer"
      aria-label="Search device types"
      class="h-11 w-full shrink-0 rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent"
      @keydown.enter.prevent="chooseFirst"
    />
    <div class="flex min-h-0 flex-1 flex-col gap-4 sm:flex-row">
      <div
        class="flex shrink-0 gap-1 overflow-auto max-sm:-mx-6 max-sm:px-6 sm:w-48 sm:flex-col"
        role="group"
        aria-label="Categories"
      >
        <button
          v-for="g in groups"
          :key="g.label"
          type="button"
          class="flex h-11 shrink-0 items-center justify-between gap-2 rounded-lg px-3 text-left text-sm whitespace-nowrap disabled:opacity-40"
          :class="
            g.id === group
              ? 'bg-ink-700 font-medium text-ink-100'
              : 'text-ink-300 enabled:hover:bg-ink-800'
          "
          :aria-pressed="g.id === group"
          :disabled="g.count === 0"
          @click="group = g.id"
        >
          {{ g.label }} <span class="text-ink-400">{{ g.count }}</span>
        </button>
      </div>
      <ul
        v-if="shown.length"
        class="min-h-0 flex-1 divide-y divide-ink-700 overflow-y-auto rounded-xl border border-ink-700 bg-ink-900"
        aria-label="Device types"
      >
        <li v-for="d in shown" :key="d.id">
          <button
            type="button"
            class="block w-full px-4 py-2.5 text-left hover:bg-ink-800"
            @click="emit('choose', d.id)"
          >
            <span class="block font-semibold">{{ d.name }}</span>
            <span class="line-clamp-1 text-sm text-ink-400">{{ d.description }}</span>
          </button>
        </li>
      </ul>
      <p v-else class="flex-1 p-4 text-sm text-ink-400">
        Nothing matches “{{ search }}”. A device with a web API may work with HTTP / REST. Bitfocus
        Companion supports many more: connect to a Companion you already run, or install one of its
        modules under Admin › Devices › Companion modules.
      </p>
    </div>
  </div>
</template>
