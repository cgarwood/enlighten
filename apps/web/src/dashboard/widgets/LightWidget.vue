<script setup lang="ts">
/**
 * A light: a bulb that glows while it's on, the level in words, an on/off switch and buttons
 * for set levels. On/off uses the power (or switch) slot when there is one, otherwise the
 * level: 0 or full.
 */
import { computed } from 'vue';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';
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
