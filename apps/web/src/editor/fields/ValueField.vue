<script setup lang="ts">
/** One key of a config object: its label, the right control for its schema, and a hint. */
import { computed } from 'vue';
import { fieldKind, HINTS, humanize, type FieldKind, type Schema } from '../fields.ts';
import ActionsField from './ActionsField.vue';
import ConditionField from './ConditionField.vue';
import DynamicField from './DynamicField.vue';
import EntityField from './EntityField.vue';
import SchemaForm from './SchemaForm.vue';
import TextInput from './TextInput.vue';
import TokensField from './TokensField.vue';
import YamlField from './YamlField.vue';

const props = defineProps<{
  name: string;
  schema?: Schema | undefined;
  kind?: FieldKind | undefined;
  modelValue: unknown;
  label?: string | undefined;
  hint?: string | undefined;
  defaultEntity?: string | undefined;
  /** Inside a per-breakpoint group: no label. */
  bare?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();

const kind = computed<FieldKind>(() => {
  if (props.kind) return props.kind;
  if (props.name === 'entity') return { kind: 'text' };
  return props.schema ? fieldKind(props.schema) : { kind: 'yaml' };
});
const set = (value: unknown) => emit('update:modelValue', value);

const BPS = ['phone', 'tablet', 'desktop'] as const;
const perBp = computed(
  () =>
    typeof props.modelValue === 'object' &&
    props.modelValue !== null &&
    !Array.isArray(props.modelValue) &&
    BPS.some((k) => k in (props.modelValue as object)),
);
function togglePerBp() {
  if (perBp.value) {
    const v = props.modelValue as Record<string, unknown>;
    set(v.tablet ?? v.desktop ?? v.phone);
  } else {
    set(props.modelValue === undefined ? undefined : { tablet: props.modelValue });
  }
}
function setBp(bp: string, value: unknown) {
  const next: Record<string, unknown> = {
    ...(props.modelValue as Record<string, unknown>),
    [bp]: value,
  };
  for (const k of BPS) if (next[k] === undefined) delete next[k];
  set(Object.keys(next).length ? next : undefined);
}

const list = computed(() => (Array.isArray(props.modelValue) ? props.modelValue.join('\n') : ''));

// ---------- Objects and lists of objects ----------
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const clean = (o: Obj) => {
  const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ''));
  return Object.keys(out).length ? out : undefined;
};
const setField = (key: string, value: unknown) =>
  set(clean({ ...(isObj(props.modelValue) ? props.modelValue : {}), [key]: value }));
const items = computed<Obj[]>(() =>
  Array.isArray(props.modelValue) ? (props.modelValue as Obj[]) : [],
);
const saveItems = (next: Obj[]) => set(next.length ? next : undefined);
function setItem(index: number, key: string, value: unknown) {
  const next = [...items.value];
  next[index] = clean({ ...next[index], [key]: value }) ?? {};
  saveItems(next);
}
function moveItem(index: number, delta: number) {
  const next = [...items.value];
  const [item] = next.splice(index, 1);
  next.splice(Math.max(0, Math.min(next.length, index + delta)), 0, item!);
  saveItems(next);
}
const hint = computed(() => props.hint ?? HINTS[props.name]);
</script>

<template>
  <div>
    <div v-if="!bare" class="flex items-center justify-between">
      <span class="ed-label">{{ label ?? humanize(name) }}</span>
      <button
        v-if="kind.kind === 'per-breakpoint'"
        type="button"
        class="mb-1 text-[11px] text-ink-400 hover:text-ink-100"
        @click="togglePerBp"
      >
        {{ perBp ? 'Same for every size' : 'Per screen size' }}
      </button>
    </div>

    <EntityField v-if="name === 'entity'" :model-value="modelValue" @update:model-value="set" />
    <TextInput
      v-else-if="kind.kind === 'text' || kind.kind === 'duration'"
      :model-value="modelValue"
      :name="name"
      :multiline="
        name === 'notes' || name === 'message' || (kind.kind === 'text' && kind.multiline)
      "
      :numeric="kind.kind === 'text' && kind.numeric"
      @update:model-value="set"
    />
    <input
      v-else-if="kind.kind === 'number'"
      type="number"
      class="ed-input"
      :min="kind.min"
      :max="kind.max"
      :step="kind.integer ? 1 : 'any'"
      :value="modelValue ?? ''"
      @change="
        set(
          ($event.target as HTMLInputElement).value === ''
            ? undefined
            : Number(($event.target as HTMLInputElement).value),
        )
      "
    />
    <div v-else-if="kind.kind === 'bool'" class="ed-seg">
      <button type="button" :class="{ on: modelValue === undefined }" @click="set(undefined)">
        Default
      </button>
      <button type="button" :class="{ on: modelValue === true }" @click="set(true)">Yes</button>
      <button type="button" :class="{ on: modelValue === false }" @click="set(false)">No</button>
    </div>
    <select
      v-else-if="kind.kind === 'enum'"
      class="ed-input"
      :value="modelValue === undefined ? '' : String(modelValue)"
      @change="
        set(
          ($event.target as HTMLSelectElement).value === ''
            ? undefined
            : ($event.target as HTMLSelectElement).value === 'false'
              ? false
              : ($event.target as HTMLSelectElement).value,
        )
      "
    >
      <option value="">(default)</option>
      <option v-for="o in kind.options" :key="o" :value="o">{{ o }}</option>
    </select>
    <DynamicField
      v-else-if="kind.kind === 'dynamic-text'"
      :model-value="modelValue"
      :name="name"
      @update:model-value="set"
    />
    <ConditionField
      v-else-if="kind.kind === 'dynamic-bool'"
      :model-value="modelValue"
      @update:model-value="set"
    />
    <ActionsField
      v-else-if="kind.kind === 'actions'"
      :model-value="modelValue"
      :default-entity="defaultEntity"
      @update:model-value="set"
    />
    <TokensField
      v-else-if="kind.kind === 'tokens'"
      :model-value="modelValue"
      @update:model-value="set"
    />
    <textarea
      v-else-if="kind.kind === 'list'"
      class="ed-input mono"
      rows="3"
      :value="list"
      placeholder="one per line"
      @change="
        set(
          ($event.target as HTMLTextAreaElement).value
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean).length
            ? ($event.target as HTMLTextAreaElement).value
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean)
            : undefined,
        )
      "
    />
    <template v-else-if="kind.kind === 'per-breakpoint'">
      <div v-if="perBp" class="space-y-1">
        <div v-for="bp in BPS" :key="bp" class="flex items-center gap-2">
          <span class="w-14 text-[11px] text-ink-400">{{ bp }}</span>
          <ValueField
            class="flex-1"
            :name="name"
            :kind="kind.inner"
            :model-value="(modelValue as Record<string, unknown>)[bp]"
            bare
            @update:model-value="setBp(bp, $event)"
          />
        </div>
      </div>
      <ValueField
        v-else
        :name="name"
        :kind="kind.inner"
        :model-value="modelValue"
        bare
        @update:model-value="set"
      />
    </template>
    <div v-else-if="kind.kind === 'object'" class="space-y-2">
      <label v-if="kind.off" class="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          :checked="modelValue === false"
          @change="set(($event.target as HTMLInputElement).checked ? false : undefined)"
        />
        Off
      </label>
      <div v-if="modelValue !== false" class="ed-card">
        <SchemaForm
          :shape="kind.shape"
          :value="isObj(modelValue) ? modelValue : {}"
          compact
          @set="setField"
        />
      </div>
    </div>
    <div v-else-if="kind.kind === 'object-list'" class="space-y-2">
      <div v-for="(item, i) in items" :key="i" class="ed-card space-y-2">
        <div class="flex justify-end gap-1">
          <button type="button" class="ed-btn small" title="Earlier" @click="moveItem(i, -1)">
            ↑
          </button>
          <button type="button" class="ed-btn small" title="Later" @click="moveItem(i, 1)">
            ↓
          </button>
          <button
            type="button"
            class="ed-btn small"
            title="Remove"
            @click="saveItems(items.filter((_, j) => j !== i))"
          >
            ×
          </button>
        </div>
        <SchemaForm :shape="kind.shape" :value="item" compact @set="(k, v) => setItem(i, k, v)" />
      </div>
      <button type="button" class="ed-btn small" @click="saveItems([...items, {}])">Add</button>
    </div>
    <YamlField v-else :model-value="modelValue" @update:model-value="set" />

    <p v-if="hint && !bare" class="ed-hint">{{ hint }}</p>
  </div>
</template>
