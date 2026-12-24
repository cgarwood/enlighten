<script setup lang="ts">
/**
 * A number to set, e.g. a variable: − and + with the value between, or a slider. The value
 * stays within the entity's minimum and maximum; while a change is on its way it shows the
 * asked-for value, marked pending.
 */
import { computed, ref } from 'vue';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import type { WidgetContext } from '../runtime.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const slot = props.ctx.slot('number');

interface NumberMeta {
  min: number;
  max: number;
  step?: number;
  unit?: string;
  mode?: 'slider' | 'stepper';
}
const meta = computed(
  () => slot.snapshot.value?.definition.capabilities.number as NumberMeta | undefined,
);
const min = computed(() => meta.value?.min ?? 0);
const max = computed(() => meta.value?.max ?? 100);
const step = computed(() => (props.widget.step as number | undefined) ?? meta.value?.step ?? 1);
const mode = computed(
  () => (props.widget.mode as 'slider' | 'stepper' | undefined) ?? meta.value?.mode ?? 'stepper',
);

/** While dragging the slider: where the finger is, not yet sent. */
const dragging = ref<number>();
const current = computed(() => {
  if (dragging.value !== undefined) return dragging.value;
  const pending = slot.pending('number');
  return typeof pending === 'number'
    ? pending
    : (slot.state<{ value: number }>('number')?.value ?? min.value);
});

const decimals = computed(() => (String(step.value).split('.')[1] ?? '').length);
const shown = computed(() => current.value.toFixed(decimals.value));

function clamp(value: number): number {
  const rounded = Number(value.toFixed(Math.max(decimals.value, 6)));
  return Math.min(max.value, Math.max(min.value, rounded));
}

async function set(value: number) {
  const next = clamp(value);
  if (!(await props.ctx.confirmed())) return;
  slot.send(
    'number',
    'set',
    { value: next },
    { target: next, confirmedBy: (s) => Math.abs((s as { value: number }).value - next) < 1e-9 },
  );
}

function onSlide(event: Event) {
  dragging.value = Number((event.target as HTMLInputElement).value);
}
function onRelease(event: Event) {
  const value = Number((event.target as HTMLInputElement).value);
  dragging.value = undefined;
  void set(value);
}
</script>

<template>
  <section class="card number-w" :class="`is-${mode}`">
    <div class="label">{{ ctx.text('title') || slot.snapshot.value?.definition.name }}</div>
    <div v-if="mode === 'stepper'" class="number-row">
      <button
        type="button"
        class="btn"
        :disabled="current <= min"
        :aria-label="`Less ${ctx.text('title') || slot.snapshot.value?.definition.name || ''}`"
        @click="set(current - step)"
      >
        −
      </button>
      <output class="number-value" :class="{ 'is-pending': slot.isPending('number') }">
        {{ shown }}<small v-if="meta?.unit">{{ meta.unit }}</small>
      </output>
      <button
        type="button"
        class="btn"
        :disabled="current >= max"
        :aria-label="`More ${ctx.text('title') || slot.snapshot.value?.definition.name || ''}`"
        @click="set(current + step)"
      >
        +
      </button>
    </div>
    <div v-else class="number-slide">
      <output class="number-value" :class="{ 'is-pending': slot.isPending('number') }">
        {{ shown }}<small v-if="meta?.unit">{{ meta.unit }}</small>
      </output>
      <input
        type="range"
        :min="min"
        :max="max"
        :step="step"
        :value="current"
        :aria-label="ctx.text('title') || slot.snapshot.value?.definition.name"
        @input="onSlide"
        @change="onRelease"
      />
    </div>
  </section>
</template>
