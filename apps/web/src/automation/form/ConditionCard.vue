<script setup lang="ts">
/** One condition in a list. */
import { computed } from 'vue';
import ConditionFields from './ConditionFields.vue';
import NotesField from './fields/NotesField.vue';
import PlainField from './fields/PlainField.vue';
import SegField from './fields/SegField.vue';
import FormCard, { type CardControls } from './FormCard.vue';
import FormField from './FormField.vue';
import {
  CONDITION_LABEL,
  conditionSummary,
  isInclude,
  isObj,
  type Obj,
  type Path,
} from './model.ts';

const props = defineProps<{ condition: unknown; path: Path; controls?: CardControls }>();
const emit = defineEmits<{ update: [value: unknown] }>();

const c = computed<Obj>(() => (isObj(props.condition) ? props.condition : {}));
const kind = computed(() =>
  typeof props.condition === 'string'
    ? 'Expression'
    : (CONDITION_LABEL[String(c.value.condition)] ?? 'Condition'),
);
function set(key: string, value: unknown) {
  const next: Obj = { ...c.value, [key]: value };
  if (value === undefined || value === '') delete next[key];
  emit('update', next);
}
const FIELDS = [
  'alias',
  'enabled',
  'notes',
  'condition',
  'entity',
  'value',
  'state',
  'match',
  'above',
  'below',
  'after',
  'before',
  'weekday',
  'value_template',
];
</script>

<template>
  <FormCard
    :path="path"
    :kind="kind"
    :title="typeof c.alias === 'string' ? c.alias : undefined"
    :summary="conditionSummary(condition)"
    :controls="controls"
    :off="c.enabled === false"
    :field-keys="FIELDS"
  >
    <template #default="{ problems }">
      <p v-if="isInclude(condition)" class="ed-hint">
        Included from {{ condition.$include }}. Edit that file to change it.
      </p>
      <template v-else>
        <ConditionFields
          :condition="condition"
          :path="path"
          :problems="problems"
          @update="emit('update', $event)"
        />
        <div v-if="typeof condition !== 'string'" class="af-row">
          <FormField label="Name" class="flex-1" name="alias" :at="path" :problems="problems">
            <PlainField
              :model-value="c.alias"
              placeholder="optional"
              @update:model-value="set('alias', $event)"
            />
          </FormField>
          <FormField label="This condition">
            <SegField
              :model-value="c.enabled === false ? false : undefined"
              :options="[[false, 'Off']]"
              unset="On"
              @update:model-value="set('enabled', $event)"
            />
          </FormField>
        </div>
        <NotesField
          v-if="typeof condition !== 'string'"
          :model-value="c.notes"
          @update:model-value="set('notes', $event)"
        />
      </template>
    </template>
  </FormCard>
</template>
