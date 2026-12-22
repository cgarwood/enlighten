<script setup lang="ts">
/**
 * The touch fader itself, drawn as in the mockups. It moves with the finger from where it was,
 * so touching it by accident changes nothing (unless `jump`; see faderDrag.ts). While dragging it shows the finger and
 * sends throttled updates; afterwards the pending value until the device confirms.
 * Positions are 0–1; `min` and `max` are the admin's floor and ceiling.
 */
import { computed, ref } from 'vue';
import type { SlotHandle } from '../runtime.ts';
import { startDrag, type FaderDrag } from './faderDrag.ts';

const props = defineProps<{
  handle: SlotHandle;
  orientation?: 'vertical' | 'horizontal' | undefined;
  min?: number | undefined;
  max?: number | undefined;
  /** Go to where it is touched, instead of moving with the finger. */
  jump?: boolean | undefined;
}>();
/** How far a finger must move, in px, before the fader does. */
const THRESHOLD_PX = 6;

const emit = defineEmits<{ dragging: [value: number | undefined] }>();

const el = ref<HTMLDivElement>();
const dragging = ref<number | undefined>();
/** The finger that has hold of the fader; others are ignored. */
let held: { pointer: number; drag: FaderDrag } | undefined;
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

/** Where the finger is along the track, 0–1 or beyond its ends, and the track's length. */
function positionAt(event: PointerEvent): { at: number; length: number } {
  const rect = el.value!.getBoundingClientRect();
  if (vertical.value) {
    const pad = 22;
    const length = Math.max(1, rect.height - 2 * pad);
    return { at: 1 - (event.clientY - rect.top - pad) / length, length };
  }
  const length = Math.max(1, rect.width);
  return { at: (event.clientX - rect.left) / length, length };
}

function down(event: PointerEvent) {
  if (held || !props.handle.available.value) return;
  // Where the page scrolls, a swipe across the fader is a scroll: only its knob moves it.
  if (
    event.pointerType === 'touch' &&
    vertical.value &&
    getComputedStyle(el.value!).touchAction !== 'none' &&
    !(event.target as Element).closest('.thumb')
  ) {
    return;
  }
  el.value!.setPointerCapture(event.pointerId);
  const { at, length } = positionAt(event);
  held = {
    pointer: event.pointerId,
    drag: startDrag({
      at,
      value: shown.value,
      min: floor.value,
      max: ceiling.value,
      threshold: THRESHOLD_PX / length,
      jump: props.jump,
    }),
  };
  move(event);
}
function move(event: PointerEvent) {
  if (held?.pointer !== event.pointerId) return;
  const value = held.drag.move(positionAt(event).at);
  if (value === undefined || value === dragging.value) return;
  dragging.value = value;
  emit('dragging', value);
  update(value);
}
function up(event: PointerEvent) {
  if (held?.pointer !== event.pointerId) return;
  held = undefined;
  if (dragging.value === undefined) return;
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
      { jump },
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
    @lostpointercapture="up"
  >
    <div class="track"><div class="fill" /></div>
    <div v-if="max !== undefined && max < 1" class="limit" />
    <div class="thumb" />
  </div>
</template>
