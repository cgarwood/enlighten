<script setup lang="ts">
/**
 * A date, a time of day or both to set, e.g. a variable, with the tablet's own picker. Values go
 * out as `YYYY-MM-DD`, `HH:MM` or `YYYY-MM-DDTHH:MM`, the shapes the picker itself uses.
 */
import { computed } from 'vue';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import type { WidgetContext } from '../runtime.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const slot = props.ctx.slot('datetime');

const meta = computed(
  () =>
    slot.snapshot.value?.definition.capabilities.datetime as
      { hasDate: boolean; hasTime: boolean } | undefined,
);
const inputType = computed(() =>
  meta.value?.hasDate === false ? 'time' : meta.value?.hasTime ? 'datetime-local' : 'date',
);

const current = computed(() => {
  const pending = slot.pending('datetime');
  const value =
    typeof pending === 'string'
      ? pending
      : (slot.state<{ value: string | null }>('datetime')?.value ?? '');
  // The picker wants no seconds and no offset.
  if (inputType.value === 'time') return value.slice(0, 5);
  if (inputType.value === 'date') return value.slice(0, 10);
  return value.slice(0, 16);
});

/** The value in words, e.g. "Sunday 3 January, 10:00". */
const words = computed(() => {
  const value = current.value;
  if (!value) return 'Not set';
  if (inputType.value === 'time') return value;
  const [date, time] = value.split('T');
  const [y, m, d] = date!.split('-').map(Number);
  const day = new Date(y!, m! - 1, d!).toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: y === new Date().getFullYear() ? undefined : 'numeric',
  });
  return time ? `${day}, ${time}` : day;
});

async function onChange(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  if (!value || value === current.value) return;
  if (!(await props.ctx.confirmed())) {
    (event.target as HTMLInputElement).value = current.value;
    return;
  }
  slot.send(
    'datetime',
    'set',
    { value },
    { target: value, confirmedBy: (s) => (s as { value: string | null }).value === value },
  );
}
</script>

<template>
  <section class="card datetime-w">
    <div class="label">{{ ctx.text('title') || slot.snapshot.value?.definition.name }}</div>
    <p class="datetime-words" :class="{ 'is-pending': slot.isPending('datetime') }">{{ words }}</p>
    <label class="search">
      <input
        :type="inputType"
        :value="current"
        :aria-label="ctx.text('title') || slot.snapshot.value?.definition.name"
        @change="onChange"
      />
    </label>
  </section>
</template>
