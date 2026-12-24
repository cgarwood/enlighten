<script setup lang="ts">
import { computed, watch } from 'vue';
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router';
import AccountMenu from './components/AccountMenu.vue';
import { auth, isAdmin } from './lib/auth.ts';
import { connect, disconnect, live, reconnectNow } from './lib/live.ts';

const route = useRoute();
const router = useRouter();

// The live connection belongs to whoever is signed in: reconnect when that changes.
const identity = computed(() =>
  auth.principal?.kind === 'user'
    ? `user:${auth.principal.user.id}:${auth.principal.user.role}`
    : auth.principal?.kind === 'panel'
      ? `panel:${auth.principal.panel.id}`
      : '',
);
watch(
  identity,
  (now, before) => {
    if (before) disconnect();
    if (now) connect();
  },
  { immediate: true },
);

// Signed out by the server (session ended, account disabled, panel removed): leave the page.
watch(identity, (now, before) => {
  if (now || !before || route.meta.access === 'public') return;
  if (before.startsWith('panel:')) void router.replace('/pair');
  else void router.replace({ path: '/login', query: { next: route.fullPath } });
});

const links = computed(() => [
  { to: '/', label: 'Dashboards' },
  { to: '/overview', label: 'Overview' },
  ...(isAdmin.value
    ? [
        { to: '/admin/dashboards', label: 'Dashboard config' },
        { to: '/admin/automations', label: 'Automations' },
        { to: '/admin/devices', label: 'Devices' },
        { to: '/admin/rooms', label: 'Rooms' },
        { to: '/admin/entities', label: 'Entities' },
        { to: '/admin/variables', label: 'Variables' },
        { to: '/admin/panels', label: 'Panels' },
        { to: '/admin/users', label: 'Users' },
      ]
    : []),
]);

const bare = computed(() => route.meta.bare === true);
const offline = computed(() => !bare.value && live.connection === 'disconnected');
</script>

<template>
  <div class="flex h-full flex-col">
    <nav
      v-if="!bare"
      class="flex h-12 shrink-0 items-center gap-1 border-b border-ink-800 px-4 text-sm"
    >
      <span class="mr-3 shrink-0 font-semibold tracking-wide whitespace-nowrap">
        Enlighten<span v-if="live.room" class="font-normal text-ink-400">
          · {{ live.room.name }}</span
        >
      </span>
      <template v-if="links.length > 1">
        <RouterLink
          v-for="link in links"
          :key="link.to"
          :to="link.to"
          class="rounded-md px-2.5 py-1.5 whitespace-nowrap"
          :class="
            route.path === link.to ? 'bg-ink-800 text-ink-100' : 'text-ink-400 hover:text-ink-100'
          "
        >
          {{ link.label }}
        </RouterLink>
      </template>
      <span
        class="ml-auto flex shrink-0 items-center gap-2 pl-2 text-xs"
        :class="live.connection === 'connected' ? 'text-ink-400' : 'text-pending'"
      >
        <span
          class="h-2 w-2 rounded-full"
          :class="live.connection === 'connected' ? 'bg-cue' : 'animate-pulse bg-pending'"
        />
        {{ live.connection === 'connected' ? 'Live' : 'Reconnecting' }}
      </span>
      <AccountMenu v-if="auth.principal?.kind === 'user'" />
      <template v-else-if="auth.principal?.kind === 'panel'">
        <span class="ml-3 text-ink-400">{{ auth.principal.panel.name }}</span>
        <RouterLink to="/login" class="ml-3 rounded-md px-2 py-1.5 text-ink-400 hover:text-ink-100">
          Sign in
        </RouterLink>
      </template>
    </nav>
    <div class="min-h-0 flex-1">
      <RouterView />
    </div>

    <!-- The whole panel goes inert while the server is unreachable. -->
    <div
      v-if="offline"
      class="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-ink-950/85 backdrop-blur-sm"
      role="alertdialog"
      aria-label="Connection lost"
    >
      <p class="text-2xl font-semibold">Lost connection to Enlighten</p>
      <p class="text-ink-300">Controls are paused. Trying to reconnect…</p>
      <button
        type="button"
        class="h-12 rounded-xl bg-ink-700 px-6 font-semibold"
        @click="reconnectNow"
      >
        Retry now
      </button>
    </div>
  </div>
</template>
