<script setup lang="ts">
/**
 * A dynamic true/false (visibility, disabled, active, when): unset, always, never, one entity
 * comparison, or an expression. Groups of conditions and state maps get a YAML box.
 */
import { computed, ref, watch } from 'vue';
import { checkTemplate, evaluateBoolean, isTemplate } from '@enlighten/core/dashboard';
import { useEditor } from '../context.ts';
import { show, useScope } from '../scope.ts';
import EntityField from './EntityField.vue';
import YamlField from './YamlField.vue';

const props = defineProps<{ modelValue: unknown }>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();
const editor = useEditor();
const scope = useScope(editor);

type Mode = 'unset' | 'yes' | 'no' | 'entity' | 'expression' | 'yaml';
const OPS = ['state', 'not', 'above', 'below'] as const;

const isEntityCondition = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  typeof (v as Record<string, unknown>).entity === 'string' &&
  !('map' in v);

const detect = (v: unknown): Mode =>
  v === undefined
    ? 'unset'
    : v === true
      ? 'yes'
      : v === false
        ? 'no'
        : isTemplate(v)
          ? 'expression'
          : isEntityCondition(v)
            ? 'entity'
            : 'yaml';
const mode = ref<Mode>(detect(props.modelValue));
watch(
  () => props.modelValue,
  (v) => {
    const m = detect(v);
    if (!(m === 'unset' && (mode.value === 'entity' || mode.value === 'expression')))
      mode.value = m;
  },
);

function switchTo(next: Mode) {
  mode.value = next;
  if (next === 'unset') emit('update:modelValue', undefined);
  if (next === 'yes') emit('update:modelValue', true);
  if (next === 'no') emit('update:modelValue', false);
  if (next === 'entity' && !isEntityCondition(props.modelValue))
    emit('update:modelValue', undefined);
  if (next === 'expression' && !isTemplate(props.modelValue)) emit('update:modelValue', undefined);
}

const cond = computed(() => (isEntityCondition(props.modelValue) ? props.modelValue : {}));
const op = computed(() => OPS.find((o) => o in cond.value) ?? 'state');
function setCond(patch: Record<string, unknown>) {
  const next: Record<string, unknown> = { ...cond.value, ...patch };
  for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === '') delete next[k];
  emit('update:modelValue', next.entity ? next : undefined);
}
function setOp(next: string) {
  const value = cond.value[op.value];
  const patch: Record<string, unknown> = { [op.value]: undefined };
  patch[next] = value;
  setCond(patch);
}
/** Text typed for a state: true/false and numbers as themselves. */
const parse = (text: string): unknown =>
  text === 'true'
    ? true
    : text === 'false'
      ? false
      : text !== '' && !Number.isNaN(Number(text))
        ? Number(text)
        : text;

const now = computed(() => evaluateBoolean(props.modelValue, scope.value));
const error = computed(() =>
  typeof props.modelValue === 'string' && isTemplate(props.modelValue)
    ? checkTemplate(props.modelValue)
    : undefined,
);
</script>

<template>
  <div class="space-y-1.5">
    <div class="ed-seg flex-wrap">
      <button type="button" :class="{ on: mode === 'unset' }" @click="switchTo('unset')">
        Default
      </button>
      <button type="button" :class="{ on: mode === 'yes' }" @click="switchTo('yes')">Yes</button>
      <button type="button" :class="{ on: mode === 'no' }" @click="switchTo('no')">No</button>
      <button type="button" :class="{ on: mode === 'entity' }" @click="switchTo('entity')">
        When…
      </button>
      <button type="button" :class="{ on: mode === 'expression' }" @click="switchTo('expression')">
        Expr
      </button>
      <button type="button" :class="{ on: mode === 'yaml' }" @click="switchTo('yaml')">YAML</button>
    </div>
    <div v-if="mode === 'entity'" class="ed-card space-y-2">
      <EntityField :model-value="cond.entity" @update:model-value="setCond({ entity: $event })" />
      <input
        class="ed-input mono"
        :value="cond.value ?? ''"
        placeholder="value (default: its main value), e.g. mute.muted"
        @change="setCond({ value: ($event.target as HTMLInputElement).value || undefined })"
      />
      <div class="flex gap-1">
        <select
          class="ed-input w-28"
          :value="op"
          @change="setOp(($event.target as HTMLSelectElement).value)"
        >
          <option value="state">is</option>
          <option value="not">is not</option>
          <option value="above">above</option>
          <option value="below">below</option>
        </select>
        <input
          class="ed-input mono flex-1"
          :value="cond[op] === undefined ? '' : String(cond[op])"
          @change="setCond({ [op]: parse(($event.target as HTMLInputElement).value) })"
        />
      </div>
    </div>
    <textarea
      v-else-if="mode === 'expression'"
      class="ed-input mono"
      rows="2"
      spellcheck="false"
      :value="typeof modelValue === 'string' ? modelValue : ''"
      placeholder="{{ level('vip1') > 0.5 }}"
      @change="emit('update:modelValue', ($event.target as HTMLTextAreaElement).value || undefined)"
    />
    <YamlField
      v-else-if="mode === 'yaml'"
      :model-value="modelValue"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <p v-if="error" class="ed-error">{{ error }}</p>
    <p v-else-if="mode !== 'unset' && mode !== 'yes' && mode !== 'no'" class="ed-hint">
      Now: {{ show(now) }}
    </p>
  </div>
</template>
