<script setup lang="ts">
/**
 * A clock capability, computed every frame from its reference point and server time, so it
 * runs smoothly with no traffic.
 */
import { computed } from 'vue';
import { clockValueAt, type ClockState } from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';
import { clockSpan, formatClock, useNow } from './shared.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const clock = props.ctx.slot('clock');
const now = useNow();

const state = computed(() => clock.state<ClockState>('clock'));
const value = computed(() => (state.value ? clockValueAt(state.value, now.value) : 0));
const countdown = computed(() => state.value?.kind === 'countdown');
const over = computed(() => countdown.value && (value.value < 0 || state.value?.overrun === true));
const running = computed(() => state.value !== undefined && state.value.rate !== 0);
const span = computed(() => (state.value ? clockSpan(state.value, value.value) : {}));
const progress = computed(() => (props.widget.progress === true ? span.value.progress : undefined));
/** Nearly out of time. Not at zero or its full length: an idle countdown rests there. */
const low = computed(() => {
  const warnAt = props.widget.warn_at as number | undefined;
  const left = span.value.leftMs;
  if (warnAt === undefined || left === undefined || span.value.progress === 0) return false;
  return left > 0 && left <= warnAt * 1000;
});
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
  <section v-if="widget.compact" class="clock-w compact" :class="{ over, low, run: running }">
    <div class="who">
      <b>{{ ctx.text('title') || clock.snapshot.value?.definition.name }}</b>
      <span v-if="widget.subtitle" class="sub">{{ ctx.text('subtitle') }}</span>
    </div>
    <span class="t">{{ display }}</span>
    <template v-if="controllable">
      <button
        type="button"
        class="btn go"
        :aria-label="running ? 'Stop' : 'Start'"
        @click="act(running ? 'stop' : 'start')"
      >
        <DashIcon :name="running ? 'pause' : 'play'" />
      </button>
      <button type="button" class="btn" aria-label="Reset" @click="act('reset')">
        <DashIcon name="reset" />
      </button>
    </template>
    <div v-if="progress !== undefined" class="clock-bar">
      <i :style="{ width: `${progress * 100}%` }" />
    </div>
  </section>
  <section v-else class="card clock-w" :class="{ over, low }">
    <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
    <div class="time">{{ display }}</div>
    <div v-if="progress !== undefined" class="clock-bar">
      <i :style="{ width: `${progress * 100}%` }" />
    </div>
    <div v-if="controllable" class="controls">
      <button v-if="!running" type="button" class="btn" @click="act('start')">Start</button>
      <button v-else type="button" class="btn" @click="act('stop')">Stop</button>
      <button type="button" class="btn" @click="act('reset')">Reset</button>
    </div>
  </section>
</template>
