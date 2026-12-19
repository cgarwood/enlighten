<script setup lang="ts">
/**
 * A clock capability, computed every frame from its reference point and server time, so it
 * runs smoothly with no traffic.
 */
import { computed } from 'vue';
import { clockValueAt, type ClockState } from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import type { WidgetContext } from '../runtime.ts';
import { formatClock, useNow } from './shared.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const clock = props.ctx.slot('clock');
const now = useNow();

const state = computed(() => clock.state<ClockState>('clock'));
const value = computed(() => (state.value ? clockValueAt(state.value, now.value) : 0));
const countdown = computed(() => state.value?.kind === 'countdown');
const over = computed(() => countdown.value && (value.value < 0 || state.value?.overrun === true));
const running = computed(() => state.value !== undefined && state.value.rate !== 0);
const display = computed(() => {
  if (!state.value) return '–:––';
  if (state.value.kind === 'time-of-day') {
    return new Date(value.value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  const text = formatClock(
    value.value,
    countdown.value && value.value > 0,
    props.widget.format as never,
  );
  return `${over.value ? '+' : ''}${text}`;
});
const controllable = computed(
  () =>
    props.widget.controls === true &&
    (clock.snapshot.value?.definition.capabilities.clock as { controllable?: boolean } | undefined)
      ?.controllable === true,
);

function act(action: 'start' | 'stop' | 'reset') {
  const before = state.value;
  clock.send('clock', action, {}, { confirmedBy: (s) => s !== before });
}
</script>

<template>
  <section class="card clock-w">
    <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
    <div class="time" :class="{ over }">{{ display }}</div>
    <div v-if="controllable" class="controls">
      <button v-if="!running" type="button" class="btn" @click="act('start')">Start</button>
      <button v-else type="button" class="btn" @click="act('stop')">Stop</button>
      <button type="button" class="btn" @click="act('reset')">Reset</button>
    </div>
  </section>
</template>
