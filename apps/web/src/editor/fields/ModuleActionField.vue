<script setup lang="ts">
/**
 * What a Companion module should do: one of its actions, and that action's options. Or, with `list`,
 * one of its feedbacks. Both come from the running module. While it can't be reached, they can still
 * be typed.
 */
import { computed, ref, useId, watch } from 'vue';
import {
  moduleActions,
  moduleOptions,
  type ModuleAction,
  type ModuleList,
  type ModuleOption,
} from '../../lib/moduleActions.ts';
import YamlField from './YamlField.vue';

type Options = Record<string, unknown>;
interface Params {
  action?: string;
  options?: Options;
}
const props = withDefaults(
  defineProps<{ entityId: string | undefined; modelValue: Params; list?: ModuleList }>(),
  { list: 'actions' },
);
const what = computed(() => (props.list === 'actions' ? 'action' : 'feedback'));
const emit = defineEmits<{ 'update:modelValue': [value: Params] }>();
const listId = useId();

const actions = ref<ModuleAction[]>();
const options = ref<ModuleOption[]>();
const problem = ref<string>();
const action = computed(() => props.modelValue.action ?? '');
const values = computed<Options>(() => props.modelValue.options ?? {});

/** Increases on every load, so that a slow answer can't show another action's options. */
let loads = 0;
async function load() {
  const mine = ++loads;
  options.value = undefined;
  problem.value = undefined;
  if (!props.entityId) {
    actions.value = undefined;
    return;
  }
  try {
    const list = await moduleActions(props.entityId, props.list);
    if (mine !== loads) return;
    actions.value = list;
    if (!list.some((a) => a.id === action.value)) return;
    const found = await moduleOptions(props.entityId, action.value, props.list);
    if (mine === loads) options.value = found;
  } catch (error) {
    if (mine === loads) problem.value = error instanceof Error ? error.message : String(error);
  }
}
watch(
  () => props.entityId,
  () => (actions.value = undefined),
);
watch([() => props.entityId, action], load, { immediate: true });

const known = computed(() => actions.value?.some((a) => a.id === action.value) ?? false);
/** Options written down that the action doesn't have; the module would refuse them. */
const strangers = computed(() =>
  options.value
    ? Object.keys(values.value).filter((id) => !options.value!.some((o) => o.id === id))
    : [],
);

function choose(id: string) {
  emit('update:modelValue', id ? { action: id } : {});
}
function setOptions(next: Options | undefined) {
  emit('update:modelValue', {
    ...(action.value ? { action: action.value } : {}),
    ...(next && Object.keys(next).length ? { options: next } : {}),
  });
}
function set(id: string, value: unknown) {
  const next = { ...values.value, [id]: value };
  if (value === undefined) delete next[id];
  setOptions(next);
}

const choiceOf = (option: ModuleOption, value: unknown) =>
  option.choices?.find((c) => String(c.id) === String(value));
const nameOf = (option: ModuleOption, value: unknown) =>
  choiceOf(option, value)?.label ?? (typeof value === 'object' ? JSON.stringify(value) : value);
function defaultText(option: ModuleOption): string {
  if (option.default === undefined || option.default === '') return '';
  const list = Array.isArray(option.default) ? option.default : [option.default];
  return `default: ${list.map((v) => nameOf(option, v)).join(', ') || 'none'}`;
}
/** Text as typed, except that a choice keeps its own type and a number is a number. */
function fromText(option: ModuleOption, text: string): unknown {
  // Leaving out a text whose default isn't empty would bring the default back.
  if (text === '') return option.type === 'text' && option.default ? '' : undefined;
  const choice = choiceOf(option, text);
  if (choice) return choice.id;
  return option.type === 'number' && !Number.isNaN(Number(text)) ? Number(text) : text;
}
const chosen = (option: ModuleOption): unknown[] => {
  const value = values.value[option.id] ?? option.default;
  // Written as text, choices are separated by commas.
  if (typeof value === 'string' && !choiceOf(option, value)) {
    return value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
  }
  return Array.isArray(value) ? value : value === undefined || value === '' ? [] : [value];
};
function toggle(option: ModuleOption, id: string | number, on: boolean) {
  const others = chosen(option).filter((v) => String(v) !== String(id));
  set(option.id, on ? [...others, id] : others);
}
const text = (event: Event) => (event.target as HTMLInputElement | HTMLSelectElement).value;
</script>

<template>
  <div class="space-y-2">
    <p v-if="!entityId" class="ed-hint">Choose the module’s entity to see what it can do.</p>
    <p v-else-if="problem" class="ed-error">
      Can’t ask the module what it can do: {{ problem }}
      <button type="button" class="ed-btn small" @click="load">Try again</button>
    </p>
    <p v-else-if="!actions" class="ed-hint">Asking the module what it can do…</p>

    <select
      v-if="actions"
      class="ed-input"
      :aria-label="`Module ${what}`"
      :value="action"
      @change="choose(text($event))"
    >
      <option value="" disabled>
        choose {{ list === 'actions' ? 'what the module does' : 'a feedback' }}
      </option>
      <option v-if="action && !known" :value="action">{{ action }} (the module has no such)</option>
      <option v-for="a in actions" :key="a.id" :value="a.id">{{ a.name }}</option>
    </select>
    <input
      v-else
      class="ed-input mono"
      :aria-label="`Module ${what}`"
      :placeholder="what"
      :value="action"
      @change="choose(text($event).trim())"
    />

    <template v-if="options">
      <div v-for="option in options" :key="option.id" class="text-sm">
        <label :for="`${listId}-${option.id}`" class="ed-label">{{ option.label }}</label>
        <div v-if="option.type === 'checkbox'" class="ed-seg">
          <button
            type="button"
            :class="{ on: values[option.id] === undefined }"
            @click="set(option.id, undefined)"
          >
            Default ({{ option.default === true ? 'yes' : 'no' }})
          </button>
          <button
            type="button"
            :class="{ on: String(values[option.id]) === 'true' }"
            @click="set(option.id, true)"
          >
            Yes
          </button>
          <button
            type="button"
            :class="{ on: String(values[option.id]) === 'false' }"
            @click="set(option.id, false)"
          >
            No
          </button>
        </div>
        <select
          v-else-if="option.type === 'dropdown' && !option.custom"
          :id="`${listId}-${option.id}`"
          class="ed-input"
          :value="
            values[option.id] === undefined
              ? ''
              : String(choiceOf(option, values[option.id])?.id ?? values[option.id])
          "
          @change="set(option.id, fromText(option, text($event)))"
        >
          <option value="">({{ defaultText(option) || 'default' }})</option>
          <option
            v-if="values[option.id] !== undefined && !choiceOf(option, values[option.id])"
            :value="String(values[option.id])"
          >
            {{ values[option.id] }} (not a choice now)
          </option>
          <option v-for="c in option.choices" :key="c.id" :value="String(c.id)">
            {{ c.label }}
          </option>
        </select>
        <div
          v-else-if="option.type === 'multidropdown'"
          class="ed-card max-h-48 space-y-1 overflow-y-auto"
        >
          <label v-for="c in option.choices" :key="c.id" class="flex items-center gap-2">
            <input
              type="checkbox"
              :checked="chosen(option).some((v) => String(v) === String(c.id))"
              @change="toggle(option, c.id, ($event.target as HTMLInputElement).checked)"
            />
            {{ c.label }}
          </label>
        </div>
        <YamlField
          v-else-if="option.type === 'other'"
          :model-value="values[option.id]"
          :rows="1"
          @update:model-value="set(option.id, $event)"
        />
        <template v-else>
          <input
            :id="`${listId}-${option.id}`"
            class="ed-input"
            :list="option.choices ? `${listId}-${option.id}-choices` : undefined"
            :placeholder="defaultText(option)"
            :value="values[option.id] ?? ''"
            @change="set(option.id, fromText(option, text($event)))"
          />
          <datalist v-if="option.choices" :id="`${listId}-${option.id}-choices`">
            <option v-for="c in option.choices" :key="c.id" :value="String(c.id)">
              {{ c.label }}
            </option>
          </datalist>
          <p v-if="option.min !== undefined && option.max !== undefined" class="ed-hint">
            From {{ option.min }} to {{ option.max }}
          </p>
        </template>
      </div>
      <p v-if="options.length === 0" class="ed-hint">This {{ what }} has no options.</p>
      <p v-for="id in strangers" :key="id" class="ed-error">
        This {{ what }} has no option “{{ id }}”.
        <button type="button" class="ed-btn small" @click="set(id, undefined)">Remove it</button>
      </p>
    </template>
    <div v-else-if="action && (problem || !entityId || (actions && !known))">
      <span class="ed-label">Options</span>
      <YamlField
        :model-value="modelValue.options"
        @update:model-value="setOptions($event as Options | undefined)"
      />
    </div>
  </div>
</template>
