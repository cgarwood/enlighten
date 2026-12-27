<script setup lang="ts">
/** A device's connection status as a coloured label, or that it is off or starting up. */
import { computed } from 'vue';
import type { DeviceCondition, DeviceStatus } from '@enlighten/core';

const props = defineProps<{ status: DeviceStatus; condition: DeviceCondition }>();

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
/** Where the condition says more than the status. */
const CONDITION: Partial<Record<DeviceCondition, { label: string; tone: string }>> = {
  off: { label: 'Off', tone: 'bg-ink-700 text-ink-300' },
  'maybe-off': { label: 'Off or unreachable', tone: 'bg-ink-700 text-ink-300' },
  starting: { label: 'Starting up', tone: 'bg-pending/15 text-pending' },
};
const shown = computed(() => CONDITION[props.condition] ?? STATUS[props.status]);
</script>

<template>
  <span class="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold" :class="shown.tone">
    {{ shown.label }}
  </span>
</template>
