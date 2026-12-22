<script setup lang="ts">
/**
 * A button of another system (Companion), drawn as it looks there. A tap presses it; with
 * `hold` it goes down on touch and up on letting go.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { assetUrl, type ButtonState } from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import type { WidgetContext } from '../runtime.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const slot = props.ctx.slot('button');
const face = computed(() => slot.state<ButtonState>('button'));
const holds = computed(() => props.widget.hold === true && !props.widget.confirm);

const image = computed(() => {
  const path = face.value?.image;
  const device = slot.snapshot.value?.definition.deviceId;
  return path && device ? assetUrl(device, path) : undefined;
});
/** A picture that didn't load, e.g. one replaced meanwhile: the text shows instead. */
const broken = ref<string>();
const label = computed(
  () =>
    props.ctx.text('title') || face.value?.text || slot.snapshot.value?.definition.name || 'Button',
);

/** Well within the time after which the driver lets go by itself. */
const REPEAT_MS = 1_000;
const down = ref(false);
let repeat: number | undefined;

function press(event: PointerEvent) {
  if (!holds.value || down.value || event.button !== 0) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  startHold();
}
function startHold() {
  down.value = true;
  slot.send('button', 'hold');
  repeat = window.setInterval(() => slot.send('button', 'hold'), REPEAT_MS);
}
function release() {
  if (!down.value) return;
  down.value = false;
  window.clearInterval(repeat);
  slot.send('button', 'release');
}
function key(event: KeyboardEvent) {
  if (!holds.value || (event.key !== ' ' && event.key !== 'Enter')) return;
  event.preventDefault();
  if (!event.repeat && !down.value) startHold();
}
// A widget that goes away or offline gets no pointerup.
onBeforeUnmount(release);
watch(slot.available, (available) => {
  if (!available) release();
});

async function tap() {
  if (holds.value) return;
  if (!(await props.ctx.confirmed())) return;
  if (await props.ctx.run(props.widget.tap)) return;
  slot.send('button', 'press');
}
</script>

<template>
  <button
    type="button"
    class="live-btn"
    :class="{
      down: down || face?.pressed,
      holds,
      'is-pending': !down && (slot.isPending('button') || ctx.tap.pending.value),
    }"
    :style="{ '--face': face?.background, '--ink': face?.color }"
    :aria-label="label"
    @click="tap"
    @pointerdown="press"
    @pointerup="release"
    @pointercancel="release"
    @lostpointercapture="release"
    @keydown="key"
    @keyup="release"
    @blur="release"
    @contextmenu.prevent
  >
    <img
      v-if="image && image !== broken"
      :src="image"
      alt=""
      draggable="false"
      @error="broken = image"
    />
    <span v-else>{{ label }}</span>
  </button>
</template>
