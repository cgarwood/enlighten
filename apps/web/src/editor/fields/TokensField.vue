<script setup lang="ts">
/** Theme tokens (`surface`, `c-audio`…) as name/value rows with colour swatches. */
import { computed } from 'vue';
import TextInput from './TextInput.vue';

const props = defineProps<{ modelValue: unknown }>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();

const rows = computed(() =>
  Object.entries((props.modelValue as Record<string, unknown> | undefined) ?? {}),
);
function save(entries: [string, unknown][]) {
  const kept = entries.filter(([k]) => k);
  emit('update:modelValue', kept.length ? Object.fromEntries(kept) : undefined);
}
function set(index: number, key: string, value: unknown) {
  const next = [...rows.value];
  next[index] = [key, value];
  save(next);
}
const isColorish = (value: unknown) =>
  typeof value === 'string' && /^(#|rgb|hsl|\$|color-mix)/.test(value);
</script>

<template>
  <div class="space-y-1">
    <div v-for="([key, value], i) in rows" :key="i" class="flex items-center gap-1">
      <input
        class="ed-input mono w-32"
        :value="key"
        @change="set(i, ($event.target as HTMLInputElement).value, value)"
      />
      <TextInput
        class="flex-1"
        :model-value="value"
        :name="isColorish(value) ? 'color' : 'token'"
        @update:model-value="set(i, key, $event ?? '')"
      />
      <input
        v-if="typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)"
        type="color"
        class="h-7 w-7 shrink-0 cursor-pointer rounded border-0 bg-transparent"
        :value="value"
        @change="set(i, key, ($event.target as HTMLInputElement).value)"
      />
      <button
        type="button"
        class="ed-btn small"
        title="Remove"
        @click="save(rows.filter((_, j) => j !== i))"
      >
        ×
      </button>
    </div>
    <button type="button" class="ed-btn small" @click="save([...rows, ['new-token', '']])">
      Add token
    </button>
  </div>
</template>
