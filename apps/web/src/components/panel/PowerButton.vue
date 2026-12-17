<script setup lang="ts">
import type { EntityId, PowerStateValue } from '@enlighten/core';
import { computed } from 'vue';
import { sendCommand } from '../../lib/live.ts';
import { useEntity } from '../../lib/useEntity.ts';

const props = defineProps<{ entityId: string | undefined; label?: string }>();
const power = useEntity(() => props.entityId, 'power');
const current = computed<PowerStateValue>(() => power.state.value?.state ?? 'unknown');

const labels: Record<PowerStateValue, string> = {
  on: 'On',
  off: 'Off',
  standby: 'Standby',
  'turning-on': 'Turning on…',
  'turning-off': 'Turning off…',
  unknown: 'Unknown',
};

const isOn = computed(() => current.value === 'on' || current.value === 'turning-on');
const transitioning = computed(
  () => current.value === 'turning-on' || current.value === 'turning-off',
);

function toggle() {
  if (!props.entityId || !power.available.value) return;
  const target = isOn.value ? 'off' : 'on';
  sendCommand(
    {
      entityId: props.entityId as EntityId,
      capability: 'power',
      action: 'set',
      params: { state: target },
    },
    // Starting the transition is the device's confirmation.
    { confirmedBy: (state) => (state as { state: PowerStateValue }).state !== current.value },
  );
}
</script>

<template>
  <button
    type="button"
    class="flex h-full min-h-16 w-full items-center justify-between gap-3 rounded-2xl border border-ink-700/60 bg-ink-850 px-4 text-left"
    :class="{ 'pending-ring': power.pending.value, offline: !power.available.value }"
    :disabled="!power.available.value"
    @click="toggle"
  >
    <span>
      <span class="block text-sm font-semibold uppercase tracking-wider text-ink-300">
        {{ label ?? power.name.value ?? 'Power' }}
      </span>
      <span class="text-lg font-semibold">{{ labels[current] }}</span>
    </span>
    <span
      class="h-5 w-5 rounded-full"
      :class="[
        isOn ? 'bg-cue shadow-[0_0_16px] shadow-cue/70' : 'bg-ink-600',
        { 'animate-pulse': transitioning },
      ]"
    />
  </button>
</template>
