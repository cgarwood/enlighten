<script setup lang="ts">
/** A read-only value with a coloured dot: device status, a sensor, power, a variable. */
import { computed } from 'vue';
import type { RunState } from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import { viewOf, type WidgetContext } from '../runtime.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const target = props.ctx.slot('target');

const view = computed(() => viewOf(target.id.value));
const unit = computed(() => {
  const capabilities = target.snapshot.value?.definition.capabilities;
  return ((capabilities?.sensor ?? capabilities?.number) as { unit?: string } | undefined)?.unit;
});

/** A script or automation: how its last run went, and why it failed or what it is retrying. */
const run = computed(() => target.state<RunState>('run'));
const RUN_LABEL: Record<RunState['state'], string> = {
  idle: 'Not run yet',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Stopped',
};
const runText = computed(() => {
  const state = run.value;
  if (!state) return undefined;
  const retrying = state.steps.find((s) => s.status === 'doing' && s.retry);
  if (state.state === 'running' && retrying?.retry) {
    return `${retrying.title}: retry ${retrying.retry.attempt} of ${retrying.retry.of}`;
  }
  return state.message ? `${RUN_LABEL[state.state]}: ${state.message}` : RUN_LABEL[state.state];
});

const text = computed(() => {
  const own = props.ctx.text('text');
  if (own) return own;
  // A script's main value is its run state; say more than the bare word.
  if (runText.value && !target.has('switch')) return runText.value;
  const value = view.value?.value;
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  // A source-select shows its option's label, not its id.
  const select = target.state<{ options: { id: string; label: string }[] }>('source-select');
  const option = select?.options.find((o) => o.id === value);
  if (option) return option.label;
  return `${String(value)}${unit.value ? ` ${unit.value}` : ''}`;
});

const severity = computed(() => {
  const own = props.ctx.text('severity');
  if (own) return own;
  const status = target.state<{ severity: string }>('status');
  if (status) return status.severity;
  if (run.value?.state === 'failed') return 'error';
  if (run.value?.steps.some((s) => s.status === 'doing' && s.retry)) return 'warning';
  const power = target.state<{ state: string }>('power')?.state;
  if (power) return power === 'on' ? 'ok' : power === 'unknown' ? 'warning' : 'off';
  return 'ok';
});
const dot = computed(() => ({ ok: 'on', warning: 'warn', error: 'err' })[severity.value] ?? '');
</script>

<template>
  <section class="card status-w">
    <span class="dot" :class="dot" />
    <DashIcon v-if="widget.icon" :name="ctx.text('icon')" />
    <b>{{ ctx.text('title') || target.snapshot.value?.definition.name }}</b>
    <span class="value">{{ text }}</span>
  </section>
</template>
