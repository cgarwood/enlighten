<script setup lang="ts">
/** Buttons for a source-select's options, the selected one lit. */
import { computed } from 'vue';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const select = props.ctx.slot('select');

type OptionConfig = string | { id: string; label?: unknown; icon?: unknown; visibility?: unknown };

const state = computed(() =>
  select.state<{ selected: string | null; options: { id: string; label: string }[] }>(
    'source-select',
  ),
);

const options = computed(() => {
  const reported = state.value?.options ?? [];
  const listed = props.widget.options as OptionConfig[] | undefined;
  if (!listed) return reported.map((o) => ({ id: o.id, label: o.label, icon: undefined }));
  return listed
    .map((entry) => (typeof entry === 'string' ? { id: entry } : entry))
    .filter((entry) => props.ctx.evaluateBool(entry.visibility, true))
    .map((entry) => {
      const label = 'label' in entry ? props.ctx.evaluate(entry.label) : undefined;
      const icon = 'icon' in entry ? props.ctx.evaluate(entry.icon) : undefined;
      return {
        id: entry.id,
        label: String(label ?? reported.find((o) => o.id === entry.id)?.label ?? entry.id),
        icon: icon === undefined ? undefined : String(icon),
      };
    });
});

const selected = computed(() => {
  const pending = select.pending('source-select');
  return typeof pending === 'string' ? pending : (state.value?.selected ?? null);
});

async function choose(id: string) {
  if (id === selected.value) return;
  if (!(await props.ctx.confirmed())) return;
  select.send(
    'source-select',
    'select',
    { option: id },
    {
      target: id,
      confirmedBy: (s) => (s as { selected: string | null }).selected === id,
    },
  );
}
</script>

<template>
  <section class="card picker" :class="{ compact: widget.compact }">
    <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
    <div
      class="options"
      :style="{ gridTemplateColumns: `repeat(${widget.columns ?? 2}, minmax(0, 1fr))` }"
    >
      <button
        v-for="option in options"
        :key="option.id"
        type="button"
        class="btn"
        :class="[
          widget.tone ?? 'accent',
          {
            active: option.id === selected,
            'is-pending': option.id === selected && select.isPending('source-select'),
          },
        ]"
        :aria-pressed="option.id === selected"
        @click="choose(option.id)"
      >
        <DashIcon v-if="option.icon" :name="option.icon" />{{ option.label }}
      </button>
    </div>
  </section>
</template>
