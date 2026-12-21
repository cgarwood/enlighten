<script setup lang="ts">
/**
 * A plain text value, with suggestions for icons and colour tokens and a preview swatch or icon,
 * depending on the key it edits.
 */
import { computed, useId } from 'vue';
import { tokenValue } from '@enlighten/core/dashboard';
import DashIcon from '../../dashboard/DashIcon.vue';
import { ICONS } from '../../dashboard/icons.ts';
import { useEditor } from '../context.ts';

const props = defineProps<{
  modelValue: unknown;
  name: string;
  multiline?: boolean | undefined;
  /** Text that reads as a number is saved as one. */
  numeric?: boolean | undefined;
  placeholder?: string | undefined;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();
const editor = useEditor();
const listId = useId();

const isIcon = computed(() => /(^|_)icon($|_)/.test(props.name));
const isColor = computed(
  () => ['color', 'background'].includes(props.name) || /color/.test(props.name),
);

const tokens = computed(() => {
  const d = editor.dashboard.value;
  const names = new Set<string>([
    'accent',
    'danger',
    'warn',
    'on',
    'pending',
    'surface',
    'surface-2',
    'surface-3',
    'text',
    'muted',
    'c-power',
    'c-audio',
    'c-light',
    'c-video',
    'c-graphics',
    'c-wall',
    ...Object.keys(d?.theme.tokens ?? {}),
    ...Object.keys(d?.tokens ?? {}),
  ]);
  return [...names].sort().map((t) => `$${t}`);
});
const options = computed(() =>
  isIcon.value ? Object.keys(ICONS).sort() : isColor.value ? tokens.value : [],
);
const text = computed(() =>
  props.modelValue === undefined || props.modelValue === null ? '' : String(props.modelValue),
);
const swatch = computed(() =>
  isColor.value && text.value ? String(tokenValue(text.value)) : undefined,
);

function update(raw: string) {
  if (raw === '') return emit('update:modelValue', undefined);
  // Keep numbers numbers when the box held one.
  if (
    (props.numeric || typeof props.modelValue === 'number') &&
    raw.trim() !== '' &&
    !Number.isNaN(Number(raw))
  ) {
    return emit('update:modelValue', Number(raw));
  }
  emit('update:modelValue', raw);
}
</script>

<template>
  <div class="flex items-center gap-1.5">
    <textarea
      v-if="multiline"
      class="ed-input"
      rows="3"
      :placeholder="placeholder"
      :value="text"
      @change="update(($event.target as HTMLTextAreaElement).value)"
    />
    <input
      v-else
      class="ed-input"
      :class="{ mono: isColor }"
      :list="options.length ? listId : undefined"
      :placeholder="placeholder"
      :value="text"
      @change="update(($event.target as HTMLInputElement).value)"
    />
    <datalist v-if="options.length" :id="listId">
      <option v-for="o in options" :key="o" :value="o" />
    </datalist>
    <span v-if="isIcon && text" class="grid h-7 w-7 shrink-0 place-items-center text-ink-100">
      <DashIcon :name="text" />
    </span>
    <span
      v-if="swatch"
      class="dash h-6 w-6 shrink-0 rounded-md border border-ink-600"
      style="position: static; display: block"
      :style="{ background: swatch }"
    />
  </div>
</template>
