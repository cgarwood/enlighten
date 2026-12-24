<script setup lang="ts">
/** `notes:` for whoever edits the file. Comments in the YAML end up here. */
import { ref, watch } from 'vue';
import PlainField from './PlainField.vue';

const props = defineProps<{ modelValue: unknown }>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();
const open = ref(typeof props.modelValue === 'string' && props.modelValue !== '');
watch(
  () => props.modelValue,
  (v) => {
    if (typeof v === 'string' && v) open.value = true;
  },
);
</script>

<template>
  <div v-if="open" class="af-field">
    <span class="ed-label">Notes</span>
    <PlainField
      kind="multiline"
      label="Notes"
      :model-value="modelValue"
      placeholder="For whoever edits this. Nothing in the room reads it."
      @update:model-value="emit('update:modelValue', $event)"
    />
  </div>
  <button v-else type="button" class="af-link" @click="open = true">+ Notes</button>
</template>
