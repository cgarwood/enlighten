<script setup lang="ts">
/**
 * A dynamic text value (title, colour, icon…): plain text, chosen by an entity's state (a state
 * map), or an `{{ expression }}`. Shows what it evaluates to now.
 */
import { computed, ref, watch } from 'vue';
import { checkTemplate, evaluateValue, isStateMap, isTemplate } from '@enlighten/core/dashboard';
import { useEditor } from '../context.ts';
import { show, useScope } from '../scope.ts';
import EntityField from './EntityField.vue';
import TextInput from './TextInput.vue';
import YamlField from './YamlField.vue';

const props = defineProps<{ modelValue: unknown; name: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();
const editor = useEditor();
const scope = useScope(editor);

type Mode = 'text' | 'state' | 'expression' | 'yaml';
const detect = (value: unknown): Mode =>
  isStateMap(value)
    ? 'state'
    : isTemplate(value)
      ? 'expression'
      : value === undefined || typeof value === 'string' || typeof value === 'number'
        ? 'text'
        : 'yaml';
const mode = ref<Mode>(detect(props.modelValue));
watch(
  () => props.modelValue,
  (value) => {
    const m = detect(value);
    if (value !== undefined && m !== mode.value) mode.value = m;
  },
);

function switchTo(next: Mode) {
  const value = props.modelValue;
  mode.value = next;
  if (next === 'state' && !isStateMap(value)) {
    emit('update:modelValue', { map: { true: value ?? '', default: '' } });
  } else if (next === 'expression' && !isTemplate(value)) {
    emit(
      'update:modelValue',
      value === undefined || value === ''
        ? undefined
        : `{{ '${String(typeof value === 'object' ? '' : value)}' }}`,
    );
  } else if (next === 'text' && (isStateMap(value) || isTemplate(value))) {
    emit('update:modelValue', undefined);
  }
}

const now = computed(() =>
  props.modelValue === undefined ? undefined : evaluateValue(props.modelValue, scope.value),
);
const error = computed(() =>
  typeof props.modelValue === 'string' && isTemplate(props.modelValue)
    ? checkTemplate(props.modelValue)
    : undefined,
);

// ---------- State map rows ----------
const map = computed(() => (isStateMap(props.modelValue) ? props.modelValue : undefined));
const rows = computed(() => Object.entries(map.value?.map ?? {}));
function setMap(patch: Record<string, unknown>) {
  const next: Record<string, unknown> = { ...map.value, ...patch };
  for (const key of Object.keys(next))
    if (next[key] === undefined || next[key] === '') delete next[key];
  emit('update:modelValue', next);
}
function setRow(index: number, key: string, value: unknown) {
  const entries = [...rows.value];
  entries[index] = [key, value];
  setMap({ map: Object.fromEntries(entries) });
}
function removeRow(index: number) {
  setMap({ map: Object.fromEntries(rows.value.filter((_, i) => i !== index)) });
}
function addRow() {
  setMap({ map: { ...map.value?.map, [`state-${rows.value.length + 1}`]: '' } });
}
</script>

<template>
  <div class="space-y-1.5">
    <div class="ed-seg">
      <button type="button" :class="{ on: mode === 'text' }" @click="switchTo('text')">Text</button>
      <button type="button" :class="{ on: mode === 'state' }" @click="switchTo('state')">
        By state
      </button>
      <button type="button" :class="{ on: mode === 'expression' }" @click="switchTo('expression')">
        Expression
      </button>
      <button v-if="mode === 'yaml'" type="button" class="on">YAML</button>
    </div>

    <TextInput
      v-if="mode === 'text'"
      :model-value="modelValue"
      :name="name"
      @update:model-value="emit('update:modelValue', $event)"
    />

    <div v-else-if="mode === 'state' && map" class="ed-card space-y-2">
      <div>
        <span class="ed-label">Entity</span>
        <EntityField
          :model-value="map.entity"
          placeholder="the widget's own entity"
          @update:model-value="setMap({ entity: $event })"
        />
      </div>
      <div>
        <span class="ed-label">Value</span>
        <input
          class="ed-input mono"
          :value="map.value ?? ''"
          placeholder="its main value, or e.g. mute.muted"
          @change="setMap({ value: ($event.target as HTMLInputElement).value || undefined })"
        />
      </div>
      <div>
        <span class="ed-label">When the value is… show</span>
        <div v-for="([key, value], i) in rows" :key="i" class="mb-1 flex gap-1">
          <input
            class="ed-input mono w-28"
            :value="key"
            @change="setRow(i, ($event.target as HTMLInputElement).value, value)"
          />
          <TextInput
            class="flex-1"
            :model-value="value"
            :name="name"
            @update:model-value="setRow(i, key, $event)"
          />
          <button type="button" class="ed-btn small" title="Remove" @click="removeRow(i)">×</button>
        </div>
        <button type="button" class="ed-btn small" @click="addRow">Add value</button>
        <p class="ed-hint">Use “default” for anything not listed.</p>
      </div>
    </div>

    <div v-else-if="mode === 'expression'">
      <textarea
        class="ed-input mono"
        rows="2"
        spellcheck="false"
        :value="typeof modelValue === 'string' ? modelValue : ''"
        placeholder="{{ state('vip1') ? 'On' : 'Off' }}"
        @change="
          emit('update:modelValue', ($event.target as HTMLTextAreaElement).value || undefined)
        "
      />
    </div>

    <YamlField
      v-else
      :model-value="modelValue"
      @update:model-value="emit('update:modelValue', $event)"
    />

    <p v-if="error" class="ed-error">{{ error }}</p>
    <p v-else-if="mode !== 'text' && modelValue !== undefined" class="ed-hint">
      Now: {{ show(now) }}
    </p>
  </div>
</template>
