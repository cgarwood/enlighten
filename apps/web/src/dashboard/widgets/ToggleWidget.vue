<script setup lang="ts">
/** On/off for a mute, power or switch: a lit button with labels for each state. */
import { computed } from 'vue';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';
import { useToggle } from './shared.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const target = props.ctx.slot('target');
const toggle = useToggle(target);

const DEFAULTS = {
  mute: { on: 'Muted', off: 'Mute', onIcon: 'mute', offIcon: 'volume', color: 'var(--danger)' },
  power: { on: 'On', off: 'Off', onIcon: 'power', offIcon: 'power', color: 'var(--on)' },
  switch: { on: 'On', off: 'Off', onIcon: 'zap', offIcon: 'zap', color: 'var(--on)' },
} as const;

const defaults = computed(
  () => DEFAULTS[(toggle.capability.value as 'mute') ?? 'switch'] ?? DEFAULTS.switch,
);
const label = computed(() =>
  toggle.transitioning.value
    ? toggle.on.value
      ? 'Turning on…'
      : 'Turning off…'
    : toggle.on.value
      ? props.ctx.text('on_label', defaults.value.on)
      : props.ctx.text('off_label', defaults.value.off),
);
const icon = computed(() =>
  toggle.on.value
    ? props.ctx.text('on_icon', props.ctx.text('icon', defaults.value.onIcon))
    : props.ctx.text('off_icon', props.ctx.text('icon', defaults.value.offIcon)),
);

async function tap() {
  if (!(await props.ctx.confirmed())) return;
  if (await props.ctx.run(props.widget.tap)) return;
  toggle.toggle();
}
</script>

<template>
  <button
    type="button"
    class="btn"
    :class="{
      active: toggle.on.value,
      'is-pending':
        toggle.pending.value !== undefined || toggle.transitioning.value || ctx.tap.pending.value,
    }"
    :style="widget.color === undefined ? { '--c': defaults.color } : undefined"
    :aria-pressed="toggle.on.value"
    @click="tap"
  >
    <DashIcon :name="icon" />
    <span>
      <template v-if="widget.title"
        >{{ ctx.text('title') }}<br /><span class="hint">{{ label }}</span></template
      >
      <template v-else>{{ label }}</template>
    </span>
  </button>
</template>
