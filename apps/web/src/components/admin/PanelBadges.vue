<script setup lang="ts">
/** Whether a panel is locked, or opened with its PIN, and whether it is connected. */
import type { PanelInfo } from '@enlighten/core';

defineProps<{ panel: PanelInfo }>();

function openText(until: number | null): string {
  if (until === null) return 'Opened with the PIN';
  const time = new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `Opened until ${time}`;
}

const badge = 'rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap';
</script>

<template>
  <span class="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-2">
    <span v-if="panel.lock?.locked" :class="[badge, 'bg-live/15 text-live']">Locked</span>
    <span
      v-else-if="panel.lock?.openUntil !== undefined"
      :class="[badge, 'bg-pending/15 text-pending']"
    >
      {{ openText(panel.lock.openUntil) }}
    </span>
    <span :class="[badge, panel.connected ? 'bg-cue/15 text-cue' : 'bg-ink-700 text-ink-300']">
      {{ panel.connected ? 'Online' : 'Offline' }}
    </span>
  </span>
</template>
