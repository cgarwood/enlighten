<script setup lang="ts">
/** First run, finished: where to go from here. */
import { computed } from 'vue';

const props = defineProps<{
  dashboard?: { id: string; title: string; blank: boolean } | undefined;
}>();

interface Next {
  to: string;
  title: string;
  text: string;
}
const next = computed<Next[]>(() => {
  const d = props.dashboard;
  const open = d && { to: `/d/${d.id}`, title: `Open ${d.title}`, text: 'See it as a panel does.' };
  const edit = d && {
    to: `/edit/${d.id}`,
    title: d.blank ? `Lay out ${d.title}` : `Edit ${d.title}`,
    text: 'Add, move and change controls in the visual editor.',
  };
  return [
    ...(d?.blank ? [edit!] : open ? [open, edit!] : []),
    ...(d ? [] : [{ to: '/admin/dashboards', title: 'Dashboards', text: 'Make one when ready.' }]),
    {
      to: '/admin/panels',
      title: 'Connect a tablet',
      text: 'Open Enlighten on it and choose “Pair this screen”, then enter its code here.',
    },
    { to: '/admin/devices', title: 'Add more devices', text: 'And see how each one is doing.' },
  ];
});
</script>

<template>
  <div class="flex flex-col gap-6">
    <header class="flex flex-col gap-2">
      <h1 class="text-2xl font-semibold">Enlighten is ready</h1>
      <p class="text-ink-300">What would you like to do next?</p>
    </header>
    <ul class="flex flex-col gap-3">
      <li v-for="(n, i) in next" :key="n.to">
        <RouterLink
          :to="n.to"
          class="block rounded-xl border px-5 py-4"
          :class="
            i === 0
              ? 'border-accent bg-accent/10 hover:bg-accent/15'
              : 'border-ink-700 bg-ink-850 hover:border-ink-600'
          "
        >
          <span class="block font-semibold">{{ n.title }}</span>
          <span class="block text-sm text-ink-300">{{ n.text }}</span>
        </RouterLink>
      </li>
    </ul>
  </div>
</template>
