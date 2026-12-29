<script setup lang="ts">
/**
 * A light: a bulb that glows while it's on, the level in words, an on/off switch and buttons
 * for set levels, with a slider if asked for. On/off uses the power (or switch) slot when there is one, otherwise the
 * level: 0 or full.
 */
import { computed, ref } from 'vue';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { SlotHandle, WidgetContext } from '../runtime.ts';
import FaderControl from './FaderControl.vue';
import { useToggle } from './shared.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const level = props.ctx.slot('level');
const power = props.ctx.slot('power');
const toggle = useToggle(power, ['power', 'switch']);
const hasPower = computed(() => toggle.capability.value !== undefined);

/** Brightness 0–1, showing a pending change while the device catches up. */
const value = computed(() => {
  const pending = level.pending('level');
  if (typeof pending === 'number') return pending;
  return level.state<{ value: number }>('level')?.value ?? 0;
});
const on = computed(() => (hasPower.value ? toggle.on.value : value.value > 0));
const percent = computed(() => (on.value ? Math.round(value.value * 100) : 0));

const levelText = computed(() => {
  if (toggle.transitioning.value) return toggle.on.value ? 'Turning on…' : 'Turning off…';
  if (!on.value) return 'Off';
  return percent.value >= 100 ? 'Full' : `${percent.value}%`;
});

const levels = computed(() => {
  const raw = props.widget.levels as
    false | (number | { value: number; label: string })[] | undefined;
  if (raw === false) return [];
  return (raw ?? [0, 25, 50, 75, 100]).map((entry) => {
    const value = typeof entry === 'number' ? entry : entry.value;
    const label =
      typeof entry === 'number'
        ? value === 0
          ? 'Off'
          : value === 100
            ? 'Full'
            : `${value}%`
        : entry.label;
    return { value, label };
  });
});
/** The button nearest the current level, if it's within a few percent. */
const activeLevel = computed(() => {
  let best: number | undefined;
  for (const { value } of levels.value) {
    const distance = Math.abs(value - percent.value);
    if (distance <= 3 && (best === undefined || distance < Math.abs(best - percent.value))) {
      best = value;
    }
  }
  return best;
});

function sendLevel(target: number) {
  level.send(
    'level',
    'set',
    { value: target },
    {
      target,
      confirmedBy: (s) => Math.abs((s as { value: number }).value - target) < 0.006,
    },
  );
}

async function setLevel(percentValue: number) {
  if (!(await props.ctx.confirmed())) return;
  if (await props.ctx.run(props.widget.tap)) return;
  if (percentValue === 0) {
    if (hasPower.value) toggle.set(false);
    else sendLevel(0);
    return;
  }
  if (hasPower.value && !toggle.on.value) toggle.set(true);
  sendLevel(percentValue / 100);
}

/**
 * The level as the slider sees it: 0 while the light is off, and moving it up from there turns
 * the light on first. Dragging to 0 only turns it off once let go, so that passing through 0
 * doesn't switch a relay off and on.
 */
const slider: SlotHandle = {
  ...level,
  state: <T,>(capability: Parameters<SlotHandle['state']>[0]) =>
    capability === 'level'
      ? ({ value: on.value ? value.value : 0 } as T)
      : level.state<T>(capability),
  send(capability, action, params, options) {
    if (hasPower.value && !toggle.on.value && Number(params?.value) > 0) toggle.set(true);
    level.send(capability, action, params, options);
  },
};
const lastDragged = ref<number | undefined>();
function dragged(position: number | undefined) {
  if (position === undefined && lastDragged.value === 0 && hasPower.value) toggle.set(false);
  lastDragged.value = position;
}

async function flip() {
  if (!(await props.ctx.confirmed())) return;
  if (hasPower.value) toggle.set(!on.value);
  else sendLevel(on.value ? 0 : 1);
}
</script>

<template>
  <section class="card light-w" :class="{ lit: on }">
    <div v-if="widget.label" class="label">{{ ctx.text('label') }}</div>
    <div class="row">
      <div class="bulb"><DashIcon :name="ctx.text('icon', 'light')" /></div>
      <div class="t">
        <b>{{ ctx.text('title') || level.snapshot.value?.definition.name }}</b>
        <span>{{ levelText }}</span>
      </div>
      <button
        type="button"
        role="switch"
        class="switch"
        :class="{ on, 'is-pending': toggle.pending.value !== undefined }"
        :aria-checked="on"
        :aria-label="ctx.text('title') || 'Light'"
        @click="flip"
      />
    </div>
    <FaderControl
      v-if="widget.slider"
      :handle="slider"
      orientation="horizontal"
      :jump="widget.touch === 'jump'"
      @dragging="dragged"
    />
    <div
      v-if="levels.length"
      class="levels"
      :style="{ gridTemplateColumns: `repeat(${levels.length}, minmax(0, 1fr))` }"
    >
      <button
        v-for="option in levels"
        :key="option.value"
        type="button"
        class="btn"
        :class="{
          active: activeLevel === option.value,
          'is-pending': level.isPending('level') || ctx.tap.pending.value,
        }"
        @click="setLevel(option.value)"
      >
        {{ option.label }}
      </button>
    </div>
  </section>
</template>
