<script setup lang="ts">
/**
 * A touch button. Without `tap` it acts on its entity: fires a trigger, toggles a switch,
 * power or mute, or selects `option` on a source-select. It is lit while `active` is true,
 * which defaults to the entity being on, muted or showing `option`.
 */
import { computed } from 'vue';
import { assetUrl } from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';
import { useToggle } from './shared.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const target = props.ctx.slot('target');
const toggle = useToggle(target, ['switch', 'power', 'mute']);

const option = computed(() => props.widget.option as string | undefined);
/** Without an `icon`, the entity's own picture on the device, e.g. a macro's icon. */
const image = computed(() => {
  const definition = target.snapshot.value?.definition;
  return definition?.image ? assetUrl(definition.deviceId, definition.image) : undefined;
});
const selected = computed(() => {
  const pending = target.pending('source-select');
  if (typeof pending === 'string') return pending;
  return target.state<{ selected: string | null }>('source-select')?.selected ?? null;
});

const kind = computed(() => {
  if (target.has('trigger')) return 'trigger';
  if (option.value !== undefined && target.has('source-select')) return 'select';
  if (toggle.capability.value) return 'toggle';
  return undefined;
});

const active = computed(() => {
  const derived =
    kind.value === 'select'
      ? selected.value === option.value
      : kind.value === 'toggle'
        ? toggle.on.value
        : false;
  return props.ctx.bool('active', derived);
});

const pending = computed(() => {
  if (props.widget.tap) return props.ctx.tap.pending.value;
  if (kind.value === 'select') return target.isPending('source-select');
  if (kind.value === 'toggle') return toggle.pending.value !== undefined;
  if (kind.value === 'trigger') return target.isPending('trigger');
  return false;
});

async function tap() {
  if (!(await props.ctx.confirmed())) return;
  if (await props.ctx.run(props.widget.tap)) return;
  switch (kind.value) {
    case 'trigger':
      target.send('trigger', 'fire');
      return;
    case 'select': {
      const value = option.value!;
      target.send(
        'source-select',
        'select',
        { option: value },
        {
          target: value,
          confirmedBy: (s) => (s as { selected: string | null }).selected === value,
        },
      );
      return;
    }
    case 'toggle':
      toggle.toggle();
      return;
  }
}
</script>

<template>
  <button
    type="button"
    class="btn"
    :class="[widget.variant ?? 'soft', { active, compact: widget.compact, 'is-pending': pending }]"
    :aria-pressed="kind === 'toggle' || kind === 'select' ? active : undefined"
    @click="tap"
  >
    <DashIcon v-if="widget.icon" :name="ctx.text('icon')" />
    <img v-else-if="image" class="i entity-icon" :src="image" alt="" draggable="false" />
    <span>
      {{ ctx.text('title') || target.snapshot.value?.definition.name }}
      <span v-if="widget.subtitle" class="hint"><br />{{ ctx.text('subtitle') }}</span>
    </span>
  </button>
</template>
