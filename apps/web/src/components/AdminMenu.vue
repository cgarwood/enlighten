<script setup lang="ts">
/** The links of the admin menu, with who is signed in and the connection below. */
import { useRoute } from 'vue-router';
import { live } from '../lib/live.ts';
import AccountMenu from './AccountMenu.vue';

defineProps<{
  /** Only icons. */
  narrow?: boolean;
  /** In the drawer of a small screen: the button closes it. */
  drawer?: boolean;
  /** How many devices can't be used now. */
  failing: number;
}>();
const emit = defineEmits<{ toggle: [] }>();
const route = useRoute();

interface Item {
  to: string;
  label: string;
  /** Lucide-style 24px stroke paths. */
  icon: string;
  /** Other pages that belong to it. */
  also?: string[];
}
const GROUPS: { title?: string; items: Item[] }[] = [
  {
    items: [
      {
        to: '/admin',
        label: 'Home',
        icon: 'M3 10 12 3l9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM9 21v-8h6v8',
      },
    ],
  },
  {
    title: 'Control',
    items: [
      {
        to: '/admin/dashboards',
        label: 'Dashboards',
        icon: 'M4 3h6v9H4zM14 3h6v5h-6zM14 12h6v9h-6zM4 16h6v5H4z',
      },
      { to: '/admin/automations', label: 'Automations', icon: 'M13 2 4 14h7l-1 8 9-12h-7z' },
      {
        to: '/admin/variables',
        label: 'Variables',
        icon: 'M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1M16 3h1a2 2 0 0 1 2 2v5a2 2 0 0 0 2 2 2 2 0 0 0-2 2v5a2 2 0 0 1-2 2h-1',
      },
    ],
  },
  {
    title: 'Equipment',
    items: [
      {
        to: '/admin/devices',
        label: 'Devices',
        icon: 'M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z',
        also: ['/admin/modules'],
      },
      {
        to: '/admin/entities',
        label: 'Entities',
        icon: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
      },
      {
        to: '/admin/rooms',
        label: 'Rooms',
        icon: 'M5 21V4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v17M2 21h20M15 12h.01',
      },
    ],
  },
  {
    title: 'Access',
    items: [
      {
        to: '/admin/panels',
        label: 'Panels',
        icon: 'M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2',
      },
      {
        to: '/admin/users',
        label: 'Users',
        icon: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
      },
    ],
  },
];

const under = (path: string) => route.path === path || route.path.startsWith(`${path}/`);
const active = (item: Item) =>
  item.to === '/admin' ? route.path === '/admin' : [item.to, ...(item.also ?? [])].some(under);
</script>

<template>
  <div class="flex h-full flex-col">
    <div class="flex h-14 shrink-0 items-center gap-2 px-3">
      <div v-if="!narrow" class="min-w-0 flex-1 pl-2">
        <div class="truncate font-semibold tracking-wide">Enlighten</div>
        <div class="truncate text-xs text-ink-400">{{ live.site?.name }}</div>
      </div>
      <button
        type="button"
        class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-400 transition hover:bg-ink-700 hover:text-ink-100"
        :aria-label="drawer ? 'Close menu' : narrow ? 'Widen menu' : 'Narrow menu'"
        @click="emit('toggle')"
      >
        <svg
          viewBox="0 0 24 24"
          class="h-5 w-5 fill-none stroke-current stroke-2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path :d="drawer ? 'M18 6 6 18M6 6l12 12' : narrow ? 'm9 6 6 6-6 6' : 'm15 6-6 6 6 6'" />
        </svg>
      </button>
    </div>

    <nav class="min-h-0 flex-1 overflow-y-auto px-3 pb-3" aria-label="Admin pages">
      <div v-for="(group, i) in GROUPS" :key="i">
        <h2
          v-if="group.title && !narrow"
          class="px-3 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-ink-400"
        >
          {{ group.title }}
        </h2>
        <hr v-else-if="group.title" class="mx-2 my-2 border-ink-700" />
        <ul class="flex flex-col gap-0.5">
          <li v-for="item in group.items" :key="item.to">
            <RouterLink
              :to="item.to"
              class="relative flex h-11 items-center gap-3 rounded-lg px-3 text-sm transition"
              :class="
                active(item)
                  ? 'bg-ink-700 font-medium text-ink-100'
                  : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100'
              "
              :aria-current="active(item) ? 'page' : undefined"
              :title="narrow ? item.label : undefined"
            >
              <svg
                viewBox="0 0 24 24"
                class="h-5 w-5 shrink-0 fill-none stroke-current stroke-2"
                :class="active(item) ? 'text-accent' : ''"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path :d="item.icon" />
              </svg>
              <span :class="narrow ? 'sr-only' : 'flex-1'">{{ item.label }}</span>
              <span
                v-if="item.to === '/admin/devices' && failing"
                class="rounded-full bg-live text-center text-xs font-semibold text-white"
                :class="narrow ? 'absolute right-1.5 top-1.5 h-2.5 w-2.5' : 'min-w-5 px-1.5 py-0.5'"
                :aria-label="`${failing} not working`"
              >
                {{ narrow ? '' : failing }}
              </span>
            </RouterLink>
          </li>
        </ul>
      </div>
    </nav>

    <div
      class="flex shrink-0 items-center gap-2 border-t border-ink-800 p-3"
      :class="narrow ? 'flex-col' : ''"
    >
      <AccountMenu :narrow="narrow ?? false" side="top" class="min-w-0" />
      <span
        class="flex items-center gap-2 text-xs"
        :class="[
          live.connection === 'connected' ? 'text-ink-400' : 'text-pending',
          narrow ? '' : 'ml-auto pr-2',
        ]"
        role="status"
      >
        <span
          class="h-2 w-2 rounded-full"
          :class="live.connection === 'connected' ? 'bg-cue' : 'animate-pulse bg-pending'"
        />
        <span :class="narrow ? 'sr-only' : ''">
          {{ live.connection === 'connected' ? 'Live' : 'Reconnecting' }}
        </span>
      </span>
    </div>
  </div>
</template>
