<script setup lang="ts">
/**
 * A value typed as text: plain text, a number, a duration (`30s`, `5m`, `00:01:30`, or seconds),
 * or a value or list of values (`on`, `12`, `true`; a comma between several), each saved as YAML
 * would read it.
 */
import { computed } from 'vue';

type Kind = 'text' | 'multiline' | 'number' | 'duration' | 'values' | 'list';
const props = defineProps<{
  modelValue: unknown;
  kind?: Kind | undefined;
  placeholder?: string | undefined;
  label?: string | undefined;
  mono?: boolean | undefined;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();

const show = (v: unknown): string =>
  v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
const text = computed(() => {
  const v = props.modelValue;
  if ((props.kind === 'values' || props.kind === 'list') && Array.isArray(v)) {
    return v.map(show).join(', ');
  }
  return show(v);
});

/** One value as typed: numbers and true/false as such, anything else as text. */
function scalar(raw: string): unknown {
  const t = raw.trim();
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t !== '' && /^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t.replace(/^(['"])(.*)\1$/, '$2');
}

function update(raw: string) {
  const t = raw.trim();
  if (t === '') return emit('update:modelValue', undefined);
  switch (props.kind) {
    case 'number':
      return emit('update:modelValue', Number.isNaN(Number(t)) ? t : Number(t));
    case 'duration':
      return emit('update:modelValue', /^\d+(\.\d+)?$/.test(t) ? Number(t) : t);
    case 'values':
    case 'list': {
      const parts = t.split(',').map((p) => (props.kind === 'list' ? p.trim() : scalar(p)));
      return emit('update:modelValue', parts.length === 1 ? parts[0] : parts);
    }
    case 'multiline':
      return emit('update:modelValue', raw.replace(/\s+$/, ''));
    default:
      return emit('update:modelValue', t);
  }
}
</script>

<template>
  <textarea
    v-if="kind === 'multiline'"
    class="ed-input"
    rows="2"
    :aria-label="label"
    :placeholder="placeholder"
    :value="text"
    @change="update(($event.target as HTMLTextAreaElement).value)"
  />
  <input
    v-else
    class="ed-input"
    :class="{ mono: mono || kind === 'duration' || kind === 'values' }"
    :aria-label="label"
    :inputmode="kind === 'number' ? 'decimal' : undefined"
    :placeholder="placeholder ?? (kind === 'duration' ? '30s, 5m, 1h or 00:01:30' : undefined)"
    :value="text"
    @change="update(($event.target as HTMLInputElement).value)"
  />
</template>
