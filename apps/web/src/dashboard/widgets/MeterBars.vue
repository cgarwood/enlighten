<script setup lang="ts">
/**
 * A meter fed by telemetry, one bar per meter channel. Drawn in an animation frame loop
 * straight to the DOM, so 20 frames a second never go through Vue's reactivity.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { subscribeTelemetry, telemetry } from '../../lib/live.ts';
import type { SlotHandle } from '../runtime.ts';

const props = defineProps<{ handle: SlotHandle }>();

const meta = computed(
  () =>
    props.handle.snapshot.value?.definition.capabilities.meter as
      { channels: string[]; range: { min: number; max: number } } | undefined,
);
const channels = computed(() => meta.value?.channels.length ?? 2);
const bars = ref<HTMLElement[]>([]);
let frame = 0;

function draw() {
  const id = props.handle.id.value;
  const values = id ? telemetry.get(id) : undefined;
  const { min, max } = meta.value?.range ?? { min: -60, max: 0 };
  bars.value.forEach((bar, i) => {
    const value = values?.[i] ?? min;
    const scale = Math.max(0, Math.min(1, (value - min) / (max - min)));
    bar.style.transform = `scaleY(${scale})`;
  });
  frame = requestAnimationFrame(draw);
}

watch(
  () => props.handle.id.value,
  (id) => id && subscribeTelemetry([id]),
  { immediate: true },
);
onMounted(() => (frame = requestAnimationFrame(draw)));
onBeforeUnmount(() => cancelAnimationFrame(frame));
</script>

<template>
  <div class="meter" aria-hidden="true">
    <i v-for="n in channels" :key="n"><b ref="bars" /></i>
  </div>
</template>
