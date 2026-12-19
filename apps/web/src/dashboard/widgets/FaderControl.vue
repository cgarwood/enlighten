<script setup lang="ts">
/**
 * The touch fader itself, drawn as in the mockups. While dragging it shows the finger and
 * sends throttled updates; afterwards the pending value until the device confirms.
 * Positions are 0–1; `min` and `max` are the admin's floor and ceiling.
 */
import { computed, ref } from 'vue';
import type { SlotHandle } from '../runtime.ts';

const props = defineProps<{
  handle: SlotHandle;
  orientation?: 'vertical' | 'horizontal' | undefined;
  min?: number | undefined;
  max?: number | undefined;
}>();
const emit = defineEmits<{ dragging: [value: number | undefined] }>();

const el = ref<HTMLDivElement>();
const dragging = ref<number | undefined>();
let lastSent = 0;
let trailing: number | undefined;

const vertical = computed(() => props.orientation !== 'horizontal');
const floor = computed(() => props.min ?? 0);
const ceiling = computed(() => props.max ?? 1);

const shown = computed(() => {
  if (dragging.value !== undefined) return dragging.value;
  const pending = props.handle.pending('level');
  if (typeof pending === 'number') return pending;
  return props.handle.state<{ value: number }>('level')?.value ?? 0;
});

function send(value: number) {
  props.handle.send(
    'level',
    'set',
    { value },
    {
      target: value,
      confirmedBy: (state) => Math.abs((state as { value: number }).value - value) < 0.006,
    },
  );
}

/** At most ~20 commands a second while dragging, always ending on the final position. */
function update(value: number, final = false) {
  window.clearTimeout(trailing);
  const now = performance.now();
  if (final || now - lastSent >= 50) {
    lastSent = now;
    send(value);
  } else {
    trailing = window.setTimeout(() => {
      lastSent = performance.now();
      send(value);
    }, 50);
  }
}

function positionAt(event: PointerEvent): number {
  const rect = el.value!.getBoundingClientRect();
  let raw: number;
  if (vertical.value) {
    const pad = 22;
    raw = 1 - (event.clientY - rect.top - pad) / (rect.height - 2 * pad);
  } else {
    raw = (event.clientX - rect.left) / rect.width;
  }
  return Math.max(floor.value, Math.min(ceiling.value, raw));
}

function down(event: PointerEvent) {
  if (!props.handle.available.value) return;
  el.value!.setPointerCapture(event.pointerId);
  move(event);
}
function move(event: PointerEvent) {
  if (!el.value?.hasPointerCapture(event.pointerId)) return;
  const value = Math.round(positionAt(event) * 1000) / 1000;
  dragging.value = value;
  emit('dragging', value);
  update(value);
}
function up(event: PointerEvent) {
  if (dragging.value === undefined) return;
  el.value?.releasePointerCapture(event.pointerId);
  update(dragging.value, true);
  dragging.value = undefined;
  emit('dragging', undefined);
}
</script>

<template>
  <div
    ref="el"
    class="fader"
    :class="[
      vertical ? 'v' : 'bar',
      { 'is-pending': handle.isPending('level') && dragging === undefined },
    ]"
    :style="{ '--v': shown * 100, '--limit': ceiling * 100 }"
    role="slider"
    :aria-valuenow="Math.round(shown * 100)"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-orientation="vertical ? 'vertical' : 'horizontal'"
    @pointerdown="down"
    @pointermove="move"
    @pointerup="up"
    @pointercancel="up"
  >
    <div class="track"><div class="fill" /></div>
    <div v-if="max !== undefined && max < 1" class="limit" />
    <div class="thumb" />
  </div>
</template>
