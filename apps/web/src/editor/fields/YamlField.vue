<script setup lang="ts">
/**
 * Any value as YAML text, for keys too free-form for a field. Applied when the box loses focus;
 * text that won't parse is kept in the box with the error, and nothing changes.
 */
import { ref, watch } from 'vue';
import { editorApi } from '../api.ts';

const props = defineProps<{ modelValue: unknown; rows?: number; file?: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();

const text = ref('');
const error = ref<string>();
const dirty = ref(false);
let shown = '';

watch(
  () => props.modelValue,
  async (value) => {
    if (dirty.value) return;
    if (value === undefined) {
      text.value = shown = '';
      return;
    }
    try {
      const { text: out } = await editorApi.writeYaml(value, props.file);
      text.value = shown = out.trimEnd();
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    }
  },
  { immediate: true, deep: true },
);

async function apply() {
  if (!dirty.value) return;
  if (text.value === shown) {
    dirty.value = false;
    return;
  }
  if (text.value.trim() === '') {
    dirty.value = false;
    error.value = undefined;
    emit('update:modelValue', undefined);
    return;
  }
  try {
    const { value } = await editorApi.readYaml(text.value);
    error.value = undefined;
    dirty.value = false;
    emit('update:modelValue', value);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
</script>

<template>
  <div>
    <textarea
      v-model="text"
      class="ed-input mono"
      spellcheck="false"
      :rows="rows ?? Math.min(14, Math.max(2, text.split('\n').length + 1))"
      @input="dirty = true"
      @blur="apply"
      @keydown.ctrl.enter="apply"
    />
    <p v-if="error" class="ed-error">{{ error }}</p>
  </div>
</template>
