<script setup lang="ts">
/** One entity or several, each with the dashboard editor's entity picker. */
import { computed, ref } from 'vue';
import EntityField from '../../../editor/fields/EntityField.vue';

const props = defineProps<{
  modelValue: unknown;
  capabilities?: string[] | undefined;
  /** Only one entity makes sense here. */
  single?: boolean | undefined;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string | string[] | undefined] }>();

const list = computed<string[]>(() =>
  Array.isArray(props.modelValue)
    ? props.modelValue.map(String)
    : typeof props.modelValue === 'string' && props.modelValue
      ? [props.modelValue]
      : [],
);
/** A blank row for one more. */
const adding = ref(false);
const rows = computed(() =>
  adding.value || list.value.length === 0 ? [...list.value, ''] : list.value,
);

function save(next: string[]) {
  const kept = next.filter(Boolean);
  emit('update:modelValue', kept.length <= 1 ? kept[0] : kept);
}
function set(index: number, value: string | undefined) {
  const next = [...rows.value];
  next[index] = value ?? '';
  if (index === list.value.length) adding.value = false;
  save(next);
}
</script>

<template>
  <div class="space-y-1.5">
    <div v-for="(r, i) in rows" :key="i" class="flex items-start gap-1.5">
      <EntityField
        class="min-w-0 flex-1"
        :model-value="r"
        :capabilities="capabilities"
        @update:model-value="set(i, $event)"
      />
      <button
        v-if="rows.length > 1"
        type="button"
        class="ed-btn small"
        :aria-label="r ? `Remove ${r}` : 'Remove'"
        @click="r ? save(list.filter((_, j) => j !== i)) : (adding = false)"
      >
        ✕
      </button>
    </div>
    <button
      v-if="!single && list.length && !adding"
      type="button"
      class="ed-btn small"
      @click="adding = true"
    >
      + Another entity
    </button>
  </div>
</template>
