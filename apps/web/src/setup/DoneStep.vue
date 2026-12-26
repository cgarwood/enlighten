<script setup lang="ts">
/** First run, finished: where to go from here. */
import { computed } from 'vue';
import DashIcon from '../dashboard/DashIcon.vue';

const props = defineProps<{
  dashboard?: { id: string; title: string; blank: boolean } | undefined;
}>();

interface Next {
  to: string;
  title: string;
  text: string;
  icon: string;
}
const next = computed<Next[]>(() => {
  const d = props.dashboard;
  const open = d && {
    to: `/d/${d.id}`,
    title: `Open ${d.title} Dashboard`,
    text: 'See your first dashboard in action.',
    icon: 'play',
  };
  // An empty dashboard has nothing to see yet.
  const layOut = d && {
    to: `/edit/${d.id}`,
    title: `Lay out ${d.title}`,
    text: 'Add controls to it in the visual editor.',
    icon: 'sliders',
  };
  const first = d?.blank ? layOut : open;
  return [
    ...(first ? [first] : []),
    {
      to: '/admin/dashboards',
      title: 'Manage dashboards',
      text: d ? 'Edit this one or make more.' : 'Make your first one when you’re ready.',
      icon: 'graphics',
    },
    {
      to: '/admin/panels',
      title: 'Pair a tablet',
      text: 'Open Enlighten on it and choose “Pair this screen”, then enter its code here.',
      icon: 'laptop',
    },
    {
      to: '/admin/devices',
      title: 'Manage devices',
      text: 'Add, edit, and remove devices.',
      icon: 'plug',
    },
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
          class="flex items-center gap-4 rounded-xl border px-4 py-4"
          :class="
            i === 0
              ? 'border-accent bg-accent/10 hover:bg-accent/15'
              : 'border-ink-700 bg-ink-900 hover:border-ink-600'
          "
        >
          <DashIcon
            :name="n.icon"
            class="h-6 w-6 shrink-0 fill-none stroke-current stroke-2"
            :class="i === 0 ? 'text-accent' : 'text-ink-400'"
          />
          <span>
            <span class="block font-semibold">{{ n.title }}</span>
            <span class="block text-sm text-ink-300">{{ n.text }}</span>
          </span>
        </RouterLink>
      </li>
    </ul>
    <footer
      class="-mx-6 -mb-6 flex justify-end border-t border-ink-700 px-6 py-4 sm:-mx-8 sm:-mb-8 sm:px-8"
    >
      <RouterLink
        to="/"
        class="flex h-11 items-center rounded-lg bg-ink-700 px-6 font-semibold transition hover:bg-ink-600"
      >
        Go to Enlighten
      </RouterLink>
    </footer>
  </div>
</template>
