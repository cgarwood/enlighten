<script setup lang="ts">
import type { EntityId } from '@enlighten/core';
/**
 * A vertical touch fader bound to a `level` capability, with an optional meter beside it.
 * While dragging it shows the finger's position and sends throttled updates; afterwards it
 * shows the pending value until the device confirms, then the confirmed value.
 */
import { SliderRange, SliderRoot, SliderThumb, SliderTrack } from 'reka-ui';
import { computed, ref } from 'vue';
import { sendCommand } from '../../lib/live.ts';
import { useEntity } from '../../lib/useEntity.ts';
import AudioMeter from './AudioMeter.vue';

const props = defineProps<{ entityId: string | undefined; meter?: boolean }>();

const level = useEntity(() => props.entityId, 'level');
const dragging = ref<number | undefined>();
let lastSent = 0;
let trailing: number | undefined;

const shown = computed(() => {
  if (dragging.value !== undefined) return dragging.value;
  const pending = level.pending.value?.target;
  if (typeof pending === 'number') return pending;
  return level.state.value?.value ?? 0;
});

const db = computed(() => {
  if (dragging.value !== undefined || level.pending.value) return undefined;
  return level.state.value?.db;
});

function send(value: number) {
  if (!props.entityId) return;
  sendCommand(
    { entityId: props.entityId as EntityId, capability: 'level', action: 'set', params: { value } },
    {
      target: value,
      confirmedBy: (state) => Math.abs((state as { value: number }).value - value) < 0.002,
    },
  );
}

/** At most ~20 commands a second while dragging, always ending on the final position. */
function onDrag(values: number[] | undefined) {
  const value = values?.[0];
  if (value === undefined) return;
  dragging.value = value;
  window.clearTimeout(trailing);
  const now = performance.now();
  if (now - lastSent >= 50) {
    lastSent = now;
    send(value);
  } else {
    trailing = window.setTimeout(() => {
      lastSent = performance.now();
      send(value);
    }, 50);
  }
}

function onCommit(values: number[]) {
  const value = values[0];
  dragging.value = undefined;
  if (value === undefined) return;
  window.clearTimeout(trailing);
  send(value);
}

const formatDb = (value: number) =>
  value <= -90 ? '−∞' : `${value > 0 ? '+' : ''}${value.toFixed(1)}`;
</script>

<template>
  <div class="flex h-full flex-col items-center gap-2">
    <div
      class="font-mono text-sm tabular-nums"
      :class="level.pending.value ? 'text-pending' : 'text-ink-300'"
    >
      {{ db === undefined ? `${Math.round(shown * 100)}%` : `${formatDb(db)} dB` }}
    </div>
    <div class="flex min-h-0 flex-1 gap-2" :class="{ offline: !level.available.value }">
      <SliderRoot
        :model-value="[shown]"
        :min="0"
        :max="1"
        :step="0.001"
        orientation="vertical"
        :disabled="!level.available.value"
        class="relative flex h-full w-16 touch-none select-none flex-col items-center"
        :aria-label="level.name.value ?? 'Fader'"
        @update:model-value="onDrag"
        @value-commit="onCommit"
      >
        <SliderTrack class="relative h-full w-2 grow rounded-full bg-ink-700">
          <SliderRange class="absolute w-full rounded-full bg-accent/70" />
        </SliderTrack>
        <SliderThumb
          class="block h-10 w-16 rounded-lg border border-ink-600 bg-ink-100 shadow-lg shadow-black/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          :class="{ 'pending-ring': level.pending.value && dragging === undefined }"
        >
          <span class="mx-auto mt-[18px] block h-0.5 w-10 bg-ink-950/70" />
        </SliderThumb>
      </SliderRoot>
      <AudioMeter v-if="meter" :entity-id="entityId" class="h-full" />
    </div>
  </div>
</template>
