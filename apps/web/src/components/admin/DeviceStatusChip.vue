<script setup lang="ts">
/** A device's connection status as a coloured label. */
import type { DeviceStatus } from '@enlighten/core';

defineProps<{ status: DeviceStatus }>();

const STATUS: Record<DeviceStatus, { label: string; tone: string }> = {
  ok: { label: 'Connected', tone: 'bg-cue/15 text-cue' },
  connecting: { label: 'Connecting', tone: 'bg-pending/15 text-pending' },
  disconnected: { label: 'Disconnected', tone: 'bg-live/15 text-live' },
  connection_failure: { label: 'Cannot connect', tone: 'bg-live/15 text-live' },
  bad_config: { label: 'Config error', tone: 'bg-live/15 text-live' },
  unknown_error: { label: 'Error', tone: 'bg-live/15 text-live' },
  unknown_warning: { label: 'Warning', tone: 'bg-pending/15 text-pending' },
  authentication_failure: { label: 'Login failed', tone: 'bg-live/15 text-live' },
  insufficient_permissions: { label: 'No permission', tone: 'bg-live/15 text-live' },
  disabled: { label: 'Disabled', tone: 'bg-ink-700 text-ink-300' },
};
</script>

<template>
  <span
    class="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold"
    :class="STATUS[status].tone"
  >
    {{ STATUS[status].label }}
  </span>
</template>
