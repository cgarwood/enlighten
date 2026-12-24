<script setup lang="ts">
/**
 * A command step: the entity, one of its capabilities' actions (`mute.set`), and that action's
 * parameters as a form, as on a dashboard button. A Companion module's `module.run` asks the
 * running module for its actions and their options. Parameters with templates, or that the
 * form can't show, are edited as YAML.
 */
import { computed, ref } from 'vue';
import { CAPABILITIES, type CapabilityType } from '@enlighten/core';
import { shapeOf } from '../../editor/fields.ts';
import ModuleActionField from '../../editor/fields/ModuleActionField.vue';
import SchemaForm from '../../editor/fields/SchemaForm.vue';
import YamlField from '../../editor/fields/YamlField.vue';
import { useForm } from './context.ts';
import EntitiesField from './fields/EntitiesField.vue';
import FormField from './FormField.vue';
import { asList, isObj, type Obj, type Path, type Problem } from './model.ts';

const props = defineProps<{ step: Obj; path: Path; problems: Problem[] }>();
const emit = defineEmits<{ update: [value: Obj] }>();
const form = useForm();

const target = computed<Obj>(() => (isObj(props.step.target) ? props.step.target : {}));
const entities = computed(() => asList(target.value.entity).map(String).filter(Boolean));
const data = computed<Obj>(() => (isObj(props.step.data) ? props.step.data : {}));
const action = computed(() => (typeof props.step.action === 'string' ? props.step.action : ''));

function patch(changes: Obj) {
  const next: Obj = { ...props.step, ...changes };
  for (const [k, v] of Object.entries(changes)) {
    if (v === undefined || (isObj(v) && Object.keys(v).length === 0 && k === 'data'))
      delete next[k];
  }
  emit('update', next);
}

/** What the entities named can do: what they all have in common. */
const capabilities = computed<CapabilityType[] | undefined>(() => {
  const lists = entities.value.map(
    (ref) => form.refs.value.find((r) => r.ref === ref)?.capabilities,
  );
  if (lists.length === 0 || lists.some((l) => !l)) return undefined;
  return (lists[0] as CapabilityType[]).filter((c) => lists.every((l) => l!.includes(c)));
});
const calls = computed(() =>
  (capabilities.value ?? (Object.keys(CAPABILITIES) as CapabilityType[])).flatMap((cap) =>
    Object.keys((CAPABILITIES[cap]?.actions ?? {}) as Record<string, unknown>).map(
      (name) => `${cap}.${name}`,
    ),
  ),
);
const moduleEntityId = computed(() =>
  entities.value.length === 1
    ? form.refs.value.find((r) => r.ref === entities.value[0])?.id
    : undefined,
);
const shape = computed(() => {
  if (!action.value.includes('.')) return undefined;
  const [cap, name] = action.value.split('.') as [CapabilityType, string];
  const schema = (CAPABILITIES[cap]?.actions as Record<string, unknown> | undefined)?.[name];
  return schema ? shapeOf(schema as never) : undefined;
});
const templated = computed(() => JSON.stringify(data.value).includes('{{'));
const asYaml = ref(false);
const yaml = computed(
  () =>
    asYaml.value ||
    templated.value ||
    (shape.value === undefined && Object.keys(data.value).length > 0),
);
</script>

<template>
  <div class="space-y-3">
    <FormField label="Entity" name="target" :at="path" :problems="problems">
      <EntitiesField
        :model-value="target.entity"
        @update:model-value="patch({ target: { ...target, entity: $event ?? '' } })"
      />
    </FormField>
    <FormField label="Command" name="action" :at="path" :problems="problems">
      <select
        class="ed-input mono"
        aria-label="Command"
        :value="action"
        @change="patch({ action: ($event.target as HTMLSelectElement).value, data: undefined })"
      >
        <option value="" disabled>choose a command</option>
        <option v-if="action && !calls.includes(action)" :value="action">{{ action }}</option>
        <option v-for="c in calls" :key="c" :value="c">{{ c }}</option>
      </select>
    </FormField>
    <FormField
      v-if="action"
      label="Parameters"
      name="data"
      :at="path"
      :problems="problems"
      :hint="templated ? 'Has {{ templates }}, so it is edited as YAML.' : undefined"
    >
      <ModuleActionField
        v-if="action === 'module.run' && !yaml"
        :entity-id="moduleEntityId"
        :model-value="data as never"
        @update:model-value="patch({ data: $event })"
      />
      <YamlField
        v-else-if="yaml"
        :model-value="step.data"
        @update:model-value="patch({ data: $event })"
      />
      <div v-else-if="shape && Object.keys(shape).length" class="ed-card">
        <SchemaForm
          :shape="shape"
          :value="data"
          compact
          @set="
            (key, value) =>
              patch({
                data: Object.fromEntries(
                  Object.entries({ ...data, [key]: value }).filter(([, v]) => v !== undefined),
                ),
              })
          "
        />
      </div>
      <p v-else class="ed-hint">This command takes no parameters.</p>
      <button
        v-if="!templated && (shape || action === 'module.run')"
        type="button"
        class="af-link"
        @click="asYaml = !asYaml"
      >
        {{ asYaml ? 'Back to the form' : 'Edit as YAML (for templates)' }}
      </button>
    </FormField>
  </div>
</template>
