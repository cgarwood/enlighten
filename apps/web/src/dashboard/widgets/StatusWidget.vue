<script setup lang="ts">
/** A read-only value with a coloured dot: device status, a sensor, power. */
import { computed } from 'vue';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import { viewOf, type WidgetContext } from '../runtime.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const target = props.ctx.slot('target');

const view = computed(() => viewOf(target.id.value));
const unit = computed(
  () =>
    (target.snapshot.value?.definition.capabilities.sensor as { unit?: string } | undefined)?.unit,
);

const text = computed(() => {
  const own = props.ctx.text('text');
  if (own) return own;
  const value = view.value?.value;
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  return `${String(value)}${unit.value ? ` ${unit.value}` : ''}`;
});

const severity = computed(() => {
  const own = props.ctx.text('severity');
  if (own) return own;
  const status = target.state<{ severity: string }>('status');
  if (status) return status.severity;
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
