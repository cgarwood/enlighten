<script setup lang="ts">
/**
 * A choice of a few values as buttons; the first, "default" one leaves the key out. With
 * `many`, several can be on at once (weekdays).
 */
const props = defineProps<{
  modelValue: unknown;
  options: readonly (readonly [value: unknown, label: string])[];
  /** Label of the button that leaves the key out; none when omitted. */
  unset?: string | undefined;
  many?: boolean | undefined;
  label?: string | undefined;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();

const chosen = (value: unknown) =>
  props.many
    ? (Array.isArray(props.modelValue) ? props.modelValue : [props.modelValue]).includes(value)
    : props.modelValue === value;

function pick(value: unknown) {
  if (!props.many) return emit('update:modelValue', value);
  const current = (
    Array.isArray(props.modelValue)
      ? props.modelValue
      : props.modelValue === undefined
        ? []
        : [props.modelValue]
  ) as unknown[];
  const next = chosen(value) ? current.filter((v) => v !== value) : [...current, value];
  // Keep the options' order.
  const ordered = props.options.map(([v]) => v).filter((v) => next.includes(v));
  emit('update:modelValue', ordered.length === 0 ? undefined : ordered);
}
</script>

<template>
  <div class="ed-seg af-seg" role="group" :aria-label="label">
    <button
      v-if="unset !== undefined"
      type="button"
      :class="{ on: modelValue === undefined }"
      @click="emit('update:modelValue', undefined)"
    >
      {{ unset }}
    </button>
    <button
      v-for="[value, text] in options"
      :key="String(value)"
      type="button"
      :class="{ on: chosen(value) }"
      :aria-pressed="chosen(value)"
      @click="pick(value)"
    >
      {{ text }}
    </button>
  </div>
</template>
