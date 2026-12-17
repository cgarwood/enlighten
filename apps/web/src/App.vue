<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { RouterLink, RouterView, useRoute } from 'vue-router';
import { connect, live, reconnectNow } from './lib/live.ts';

onMounted(connect);
const route = useRoute();
const offline = computed(() => live.connection === 'disconnected');
</script>

<template>
  <div class="flex h-full flex-col">
    <nav class="flex h-12 shrink-0 items-center gap-1 border-b border-ink-800 px-4 text-sm">
      <span class="mr-4 font-semibold tracking-wide">
        Enlighten<span v-if="live.room" class="font-normal text-ink-400">
          · {{ live.room.name }}</span
        >
      </span>
      <RouterLink
        v-for="link in [
          { to: '/', label: 'Panel' },
          { to: '/admin/devices', label: 'Devices' },
        ]"
        :key="link.to"
        :to="link.to"
        class="rounded-md px-3 py-1.5"
        :class="
          route.path === link.to ? 'bg-ink-800 text-ink-100' : 'text-ink-400 hover:text-ink-100'
        "
      >
        {{ link.label }}
      </RouterLink>
      <span
        class="ml-auto flex items-center gap-2 text-xs"
        :class="live.connection === 'connected' ? 'text-ink-400' : 'text-pending'"
      >
        <span
          class="h-2 w-2 rounded-full"
          :class="live.connection === 'connected' ? 'bg-cue' : 'animate-pulse bg-pending'"
        />
        {{ live.connection === 'connected' ? 'Live' : 'Reconnecting' }}
      </span>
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
