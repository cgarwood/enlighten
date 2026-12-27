<script setup lang="ts">
/**
 * The admin pages' menu. Beside the page on a wide screen, where it can be narrowed to icons; on
 * a small one a bar with a button that slides it in.
 */
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { live } from '../lib/live.ts';
import { healthOf } from '../overview/summary.ts';
import AdminMenu from './AdminMenu.vue';

const NARROW_KEY = 'enlighten.menu-narrow';
const route = useRoute();

function stored(): boolean {
  try {
    return localStorage.getItem(NARROW_KEY) === '1';
  } catch {
    return false;
  }
}
const narrow = ref(stored());
watch(narrow, (now) => {
  try {
    localStorage.setItem(NARROW_KEY, now ? '1' : '0');
  } catch {
    // Only not remembered.
  }
});

const drawer = ref(false);
watch(
  () => route.fullPath,
  () => (drawer.value = false),
);
// Turning a tablet can make room for the menu itself.
const wide = window.matchMedia('(min-width: 64rem)');
const onWide = () => wide.matches && (drawer.value = false);
wide.addEventListener('change', onWide);
onBeforeUnmount(() => wide.removeEventListener('change', onWide));

const failing = computed(
  () =>
    [...live.devices.values()].filter(
      // Those that only lost what powers them are part of its problem.
      (d) => healthOf(d.status, d.condition) === 'offline' && !d.behind,
    ).length,
);
</script>

<template>
  <aside
    class="hidden shrink-0 border-r border-ink-800 bg-ink-900 transition-[width] motion-reduce:transition-none lg:block"
    :class="narrow ? 'w-17' : 'w-60'"
  >
    <AdminMenu :narrow="narrow" :failing="failing" @toggle="narrow = !narrow" />
  </aside>

  <header
    class="flex h-14 shrink-0 items-center gap-2 border-b border-ink-800 bg-ink-900 px-2 lg:hidden"
  >
    <button
      type="button"
      class="relative flex h-11 w-11 items-center justify-center rounded-lg hover:bg-ink-700"
      aria-label="Menu"
      :aria-expanded="drawer"
      @click="drawer = true"
    >
      <svg viewBox="0 0 24 24" class="h-6 w-6 fill-none stroke-current stroke-2" aria-hidden="true">
        <path d="M4 6h16M4 12h16M4 18h16" stroke-linecap="round" />
      </svg>
      <span v-if="failing" class="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-live" />
    </button>
    <span class="min-w-0 flex-1 truncate font-semibold">{{ live.site?.name ?? 'Enlighten' }}</span>
    <span v-if="live.connection !== 'connected'" class="pr-2 text-xs text-pending">
      Reconnecting
    </span>
  </header>

  <DialogRoot v-model:open="drawer">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-40 bg-black/60" />
      <DialogContent
        class="menu-drawer fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] border-r border-ink-700 bg-ink-900 outline-none"
      >
        <DialogTitle class="sr-only">Menu</DialogTitle>
        <DialogDescription class="sr-only">The admin pages</DialogDescription>
        <AdminMenu :failing="failing" drawer @toggle="drawer = false" />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style>
@media (prefers-reduced-motion: no-preference) {
  .menu-drawer[data-state='open'] {
    animation: menu-in 0.18s ease-out;
  }
}
@keyframes menu-in {
  from {
    transform: translateX(-100%);
  }
}
</style>
