<script setup lang="ts">
/**
 * A condition's fields by its type. A bare template (`"{{ … }}"`) is shorthand for a template
 * condition and stays one.
 */
import { computed } from 'vue';
import ConditionList from './ConditionList.vue';
import { WEEKDAYS_SHORT } from './fieldData.ts';
import EntitiesField from './fields/EntitiesField.vue';
import JexlField from './fields/JexlField.vue';
import PlainField from './fields/PlainField.vue';
import SegField from './fields/SegField.vue';
import FormField from './FormField.vue';
import {
  asList,
  CONDITION_LABEL,
  CONDITION_TYPES,
  isObj,
  newCondition,
  type Obj,
  type Path,
  type Problem,
} from './model.ts';

const props = defineProps<{
  condition: unknown;
  path: Path;
  problems: Problem[];
  /** Leave out the type picker (the step around it has its own). */
  fixedType?: boolean;
}>();
const emit = defineEmits<{ update: [value: unknown] }>();

const shorthand = computed(() => typeof props.condition === 'string');
const c = computed<Obj>(() => (isObj(props.condition) ? props.condition : {}));
const type = computed(() => (shorthand.value ? 'template' : String(c.value.condition ?? '')));

function set(key: string, value: unknown) {
  const next: Obj = { ...c.value, [key]: value };
  if (value === undefined || value === '') delete next[key];
  emit('update', next);
}
function changeType(next: string) {
  if (shorthand.value) {
    emit('update', {
      ...newCondition(next),
      ...(next === 'template' ? { value_template: props.condition } : {}),
    });
    return;
  }
  const keep = Object.fromEntries(
    ['notes', 'alias', 'enabled', 'entity', 'value'].flatMap((k) =>
      k in c.value ? [[k, c.value[k]]] : [],
    ),
  );
  const fresh = newCondition(next);
  for (const k of ['entity', 'value']) if (!(k in fresh)) delete keep[k];
  emit('update', { ...fresh, ...keep, condition: next });
}
</script>

<template>
  <div class="space-y-3">
    <FormField v-if="!fixedType" label="Condition">
      <select
        class="ed-input"
        aria-label="Condition type"
        :value="type"
        @change="changeType(($event.target as HTMLSelectElement).value)"
      >
        <option v-if="!(type in CONDITION_LABEL)" :value="type">{{ type || 'choose' }}</option>
        <option v-for="[value, label] in CONDITION_TYPES" :key="value" :value="value">
          {{ label }}
        </option>
      </select>
    </FormField>

    <JexlField
      v-if="shorthand"
      whole
      label="Expression"
      :model-value="condition"
      @update:model-value="emit('update', $event ?? '')"
    />

    <template v-else-if="type === 'state' || type === 'numeric_state'">
      <FormField label="Entity" name="entity" :at="path" :problems="problems">
        <EntitiesField :model-value="c.entity" @update:model-value="set('entity', $event)" />
      </FormField>
      <FormField
        label="Value"
        name="value"
        :at="path"
        :problems="problems"
        hint="Empty: the entity's main value. Or a path such as mute.muted."
      >
        <PlainField :model-value="c.value" mono @update:model-value="set('value', $event)" />
      </FormField>
      <template v-if="type === 'state'">
        <FormField
          label="Is"
          name="state"
          :at="path"
          :problems="problems"
          hint="A comma between several: any of them matches."
        >
          <PlainField
            kind="values"
            :model-value="c.state"
            @update:model-value="set('state', $event)"
          />
        </FormField>
        <FormField
          v-if="Array.isArray(c.entity)"
          label="Every entity, or any"
          name="match"
          :at="path"
          :problems="problems"
        >
          <SegField
            :model-value="c.match"
            unset="All"
            :options="[['any', 'Any']]"
            @update:model-value="set('match', $event)"
          />
        </FormField>
      </template>
      <div v-else class="af-grid">
        <FormField label="Above" name="above" :at="path" :problems="problems">
          <PlainField
            kind="number"
            :model-value="c.above"
            @update:model-value="set('above', $event)"
          />
        </FormField>
        <FormField label="Below" name="below" :at="path" :problems="problems">
          <PlainField
            kind="number"
            :model-value="c.below"
            @update:model-value="set('below', $event)"
          />
        </FormField>
      </div>
    </template>

    <template v-else-if="type === 'time'">
      <div class="af-grid">
        <FormField label="After" name="after" :at="path" :problems="problems">
          <PlainField
            mono
            :model-value="c.after"
            placeholder="22:00"
            @update:model-value="set('after', $event)"
          />
        </FormField>
        <FormField label="Before" name="before" :at="path" :problems="problems">
          <PlainField
            mono
            :model-value="c.before"
            placeholder="06:00"
            @update:model-value="set('before', $event)"
          />
        </FormField>
      </div>
      <FormField label="On" name="weekday" :at="path" :problems="problems" hint="None: every day.">
        <SegField
          many
          :model-value="c.weekday"
          :options="WEEKDAYS_SHORT"
          @update:model-value="set('weekday', $event)"
        />
      </FormField>
    </template>

    <FormField
      v-else-if="type === 'template'"
      label="Expression"
      name="value_template"
      template
      :at="path"
      :problems="problems"
    >
      <JexlField
        whole
        :model-value="c.value_template"
        @update:model-value="set('value_template', $event)"
      />
    </FormField>

    <FormField
      v-else-if="type === 'and' || type === 'or' || type === 'not'"
      :label="
        type === 'and'
          ? 'All of these hold'
          : type === 'or'
            ? 'Any of these holds'
            : 'None of these holds'
      "
    >
      <ConditionList
        :value="c.conditions"
        :path="[...path, 'conditions']"
        @update="set('conditions', $event)"
      />
    </FormField>
    <p v-if="!shorthand && type === 'not' && asList(c.conditions).length === 0" class="ed-hint">
      Add the conditions that must not hold.
    </p>
  </div>
</template>
