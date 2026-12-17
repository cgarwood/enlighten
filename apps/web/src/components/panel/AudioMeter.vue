<script setup lang="ts">
/**
 * A stereo audio meter fed by telemetry. Drawn in an animation frame loop straight to the DOM,
 * so 20 frames a second per channel never go through Vue's reactivity.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { live, subscribeTelemetry, telemetry } from '../../lib/live.ts';

const props = defineProps<{ entityId: string | undefined }>();

const bars = ref<HTMLDivElement[]>([]);
let frame = 0;

/** dBFS to bar height: -60 dB at the bottom, 0 dB at the top. */
const height = (db: number) => Math.max(0, Math.min(1, (db + 60) / 60));

function draw() {
  const values = props.entityId ? telemetry.get(props.entityId) : undefined;
  const meta = props.entityId
    ? live.entities.get(props.entityId)?.definition.capabilities.meter
    : undefined;
  bars.value.forEach((bar, i) => {
    const value = values?.[i] ?? meta?.range.min ?? -60;
    bar.style.transform = `scaleY(${height(value)})`;
  });
  frame = requestAnimationFrame(draw);
}

watch(
  () => props.entityId,
  (id) => id && subscribeTelemetry([id]),
  { immediate: true },
);
onMounted(() => (frame = requestAnimationFrame(draw)));
onBeforeUnmount(() => cancelAnimationFrame(frame));
</script>

<template>
  <div class="flex w-5 gap-0.5 rounded-sm bg-ink-900 p-0.5" aria-hidden="true">
    <div v-for="side in 2" :key="side" class="relative h-full flex-1 overflow-hidden rounded-[1px]">
      <!-- Green to amber to red, revealed from the bottom. -->
      <div
        ref="bars"
        class="absolute inset-0 origin-bottom bg-linear-to-t from-cue via-cue via-70% to-live will-change-transform"
        style="transform: scaleY(0)"
      />
    </div>
  </div>
</template>
