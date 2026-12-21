<script setup lang="ts">
/** A form for a config object, one field per key its schema allows. */
import { computed } from 'vue';
import type { Schema } from '../fields.ts';
import ValueField from './ValueField.vue';

const props = defineProps<{
  shape: Record<string, Schema>;
  value: Record<string, unknown>;
  /** Keys handled elsewhere. */
  skip?: string[] | undefined;
  /** Only these keys, in this order. */
  only?: string[] | undefined;
  compact?: boolean;
  defaultEntity?: string | undefined;
  labels?: Record<string, string> | undefined;
  hints?: Record<string, string> | undefined;
}>();
const emit = defineEmits<{ set: [key: string, value: unknown] }>();

const keys = computed(() =>
  (props.only ?? Object.keys(props.shape)).filter(
    (k) => k in props.shape && !props.skip?.includes(k) && k !== 'type',
  ),
);
</script>

<template>
  <div :class="compact ? 'space-y-2' : 'space-y-3.5'">
    <ValueField
      v-for="key in keys"
      :key="key"
      :name="key"
      :schema="shape[key]"
      :model-value="value[key]"
      :label="labels?.[key]"
      :hint="hints?.[key]"
      :default-entity="defaultEntity"
      @update:model-value="emit('set', key, $event)"
    />
  </div>
</template>
