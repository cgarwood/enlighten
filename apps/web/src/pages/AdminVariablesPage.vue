<script setup lang="ts">
/**
 * Enlighten's own variables: values the server keeps (on/off, number, text, a choice, a date or
 * time) that panels show and set with the usual widgets, and automations read and change as
 * `variable.<id>`. Define them here, set them directly, choose who may change them.
 */
import {
  type EntitySnapshot,
  type PanelInfo,
  type DeviceUse,
  type VariableChangeRule,
  type VariableDefinitionInput,
  type VariableInfo,
  type VariableType,
  VARIABLE_TYPE_NAMES,
  VARIABLE_TYPES,
  variableCapability,
  slugify,
} from '@enlighten/core';
import { primaryValue } from '@enlighten/core/dashboard';
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';
import { computed, onMounted, ref, watch } from 'vue';
import { ApiError, api } from '../lib/api.ts';
import { failureFor, live, pendingFor, sendCommand, subscribe } from '../lib/live.ts';

const variables = ref<VariableInfo[]>([]);
const panels = ref<PanelInfo[]>([]);
const loadError = ref<string>();
const loaded = ref(false);

async function load() {
  try {
    [variables.value, panels.value] = await Promise.all([api.variables(), api.panels()]);
    loadError.value = undefined;
    subscribe(variables.value.map((v) => v.entityId));
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error);
  }
  loaded.value = true;
}
onMounted(load);
// Another admin changed them.
watch(() => live.variablesVersion, load);
// A value changed somewhere (a panel, an automation): fetch who changed it and when.
let refetch: number | undefined;
watch(
  () => variables.value.map((v) => JSON.stringify(valueOf(v))).join('|'),
  (now, before) => {
    if (before === undefined || now === before) return;
    window.clearTimeout(refetch);
    refetch = window.setTimeout(() => void load(), 400);
  },
);

// --- values ---------------------------------------------------------------------------------

/** The live value when the server has sent it, else the one the list came with. */
function valueOf(v: VariableInfo): VariableInfo['value'] {
  const snapshot = live.entities.get(v.entityId) as EntitySnapshot | undefined;
  if (!snapshot) return v.value;
  const value = primaryValue(snapshot.state);
  return value === undefined ? v.value : (value as VariableInfo['value']);
}

function setValue(v: VariableInfo, value: unknown) {
  const capability = variableCapability(v.type);
  const [action, params] =
    capability === 'switch'
      ? ['set', { on: value }]
      : capability === 'source-select'
        ? ['select', { option: value }]
        : ['set', { value }];
  sendCommand({ entityId: v.entityId, capability, action, params } as never, { target: value });
}

const failure = (v: VariableInfo) => failureFor(v.entityId, variableCapability(v.type))?.message;
const pending = (v: VariableInfo) =>
  pendingFor(v.entityId, variableCapability(v.type)) !== undefined;

function onNumber(v: VariableInfo, event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.value === '') return;
  setValue(v, Number(input.value));
}

const inputType = (v: VariableInfo) =>
  v.type !== 'datetime' ? 'text' : !v.hasDate ? 'time' : v.hasTime ? 'datetime-local' : 'date';

// --- the table --------------------------------------------------------------------------------

const RULES: Record<VariableChangeRule, string> = {
  anyone: 'Anyone',
  technicians: 'Technicians',
  admins: 'Admins',
  panels: 'Some panels',
};

function who(v: VariableInfo): string {
  return v.change === 'panels' ? (v.panels ?? []).join(', ') : RULES[v.change];
}

function when(at: number | undefined): string {
  if (at === undefined) return '';
  const date = new Date(at);
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
}

function settingsOf(v: VariableInfo): string {
  switch (v.type) {
    case 'number':
      return `${v.min}–${v.max}${v.step ? `, step ${v.step}` : ''}${v.unit ? ` ${v.unit}` : ''}`;
    case 'text':
      return v.maxLength ? `up to ${v.maxLength} characters` : '';
    case 'choice':
      return `${v.options.length} options`;
    case 'datetime':
      return v.hasDate && v.hasTime ? 'date and time' : v.hasDate ? 'date' : 'time';
    default:
      return '';
  }
}

const listError = ref<string>();

async function move(index: number, by: -1 | 1) {
  const ids = variables.value.map((v) => v.id);
  const [moved] = ids.splice(index, 1);
  ids.splice(index + by, 0, moved!);
  try {
    variables.value = await api.orderVariables(ids);
    listError.value = undefined;
  } catch (error) {
    listError.value = error instanceof Error ? error.message : String(error);
  }
}

// --- add / edit -------------------------------------------------------------------------------

interface Form {
  id: string;
  name: string;
  type: VariableType;
  notes: string;
  change: VariableChangeRule;
  panels: string[];
  /** As typed: blank means none. */
  initial: string;
  initialOn: boolean;
  min: string;
  max: string;
  step: string;
  unit: string;
  /** '' for the default, − and + buttons. */
  mode: '' | 'slider';
  maxLength: string;
  pattern: string;
  options: string;
  hasDate: boolean;
  hasTime: boolean;
}

const blank = (): Form => ({
  id: '',
  name: '',
  type: 'boolean',
  notes: '',
  change: 'anyone',
  panels: [],
  initial: '',
  initialOn: false,
  min: '0',
  max: '100',
  step: '1',
  unit: '',
  mode: '',
  maxLength: '',
  pattern: '',
  options: '',
  hasDate: true,
  hasTime: true,
});

const open = ref(false);
const editing = ref<VariableInfo>();
const form = ref<Form>(blank());
/** The id follows the name until someone types one. */
const idTouched = ref(false);
const formError = ref<string>();
const saving = ref(false);
/** What uses the variable being renamed: undefined while loading or not renaming. */
const renameUses = ref<DeviceUse[] | null>();

function startAdd() {
  editing.value = undefined;
  form.value = blank();
  idTouched.value = false;
  formError.value = undefined;
  open.value = true;
}

function startEdit(v: VariableInfo) {
  editing.value = v;
  idTouched.value = true;
  formError.value = undefined;
  renameUses.value = undefined;
  const initial = v.initial;
  form.value = {
    ...blank(),
    id: v.id,
    name: v.name,
    type: v.type,
    notes: v.notes ?? '',
    change: v.change,
    panels: [...(v.panels ?? [])],
    initial:
      initial === undefined || initial === null || typeof initial === 'boolean'
        ? ''
        : String(initial),
    initialOn: initial === true,
    ...(v.type === 'number'
      ? {
          min: String(v.min),
          max: String(v.max),
          step: v.step === undefined ? '' : String(v.step),
          unit: v.unit ?? '',
          mode: v.mode === 'slider' ? 'slider' : '',
        }
      : {}),
    ...(v.type === 'text'
      ? {
          maxLength: v.maxLength === undefined ? '' : String(v.maxLength),
          pattern: v.pattern ?? '',
        }
      : {}),
    ...(v.type === 'choice' ? { options: v.options.join('\n') } : {}),
    ...(v.type === 'datetime' ? { hasDate: v.hasDate, hasTime: v.hasTime } : {}),
  };
  open.value = true;
}

watch(
  () => form.value.name,
  (name) => {
    if (!idTouched.value)
      form.value.id = slugify(name)
        .replace(/-/g, '_')
        .replace(/^[^a-z]+/, '');
  },
);

const renaming = computed(() => editing.value !== undefined && form.value.id !== editing.value.id);
watch(renaming, async (now) => {
  if (!now || !editing.value) return;
  const id = editing.value.id;
  renameUses.value = undefined;
  const found = await api.variableUsage(id).catch(() => null);
  if (editing.value?.id === id) renameUses.value = found;
});

/** Panels the rule may name: those adopted, and names it already has that aren't. */
const panelChoices = computed(() => {
  const names = panels.value.map((p) => p.name);
  for (const name of form.value.panels) if (!names.includes(name)) names.push(name);
  return names;
});

function togglePanel(name: string) {
  const list = form.value.panels;
  form.value.panels = list.includes(name) ? list.filter((n) => n !== name) : [...list, name];
}

const num = (text: string) => (text.trim() === '' ? undefined : Number(text));

/** The definition the form describes. */
function definition(): VariableDefinitionInput {
  const f = form.value;
  const base = {
    id: f.id.trim(),
    name: f.name.trim(),
    ...(f.notes.trim() ? { notes: f.notes.trim() } : {}),
    change: f.change,
    ...(f.change === 'panels' ? { panels: f.panels } : {}),
  };
  const initial = f.initial.trim();
  switch (f.type) {
    case 'boolean':
      return { ...base, type: 'boolean', ...(f.initialOn ? { initial: true } : {}) };
    case 'number':
      return {
        ...base,
        type: 'number',
        min: num(f.min) ?? 0,
        max: num(f.max) ?? 0,
        ...(num(f.step) !== undefined ? { step: num(f.step)! } : {}),
        ...(f.unit.trim() ? { unit: f.unit.trim() } : {}),
        ...(f.mode ? { mode: f.mode } : {}),
        ...(initial ? { initial: Number(initial) } : {}),
      };
    case 'text':
      return {
        ...base,
        type: 'text',
        ...(num(f.maxLength) !== undefined ? { maxLength: num(f.maxLength)! } : {}),
        ...(f.pattern ? { pattern: f.pattern } : {}),
        ...(f.initial ? { initial: f.initial } : {}),
      };
    case 'choice':
      return {
        ...base,
        type: 'choice',
        options: f.options
          .split('\n')
          .map((o) => o.trim())
          .filter(Boolean),
        ...(initial ? { initial } : {}),
      };
    case 'datetime':
      return {
        ...base,
        type: 'datetime',
        hasDate: f.hasDate,
        hasTime: f.hasTime,
        ...(initial ? { initial } : {}),
      };
  }
}

const choiceOptions = computed(() =>
  form.value.options
    .split('\n')
    .map((o) => o.trim())
    .filter(Boolean),
);

const typeChanged = computed(
  () => editing.value !== undefined && form.value.type !== editing.value.type,
);

async function save() {
  saving.value = true;
  formError.value = undefined;
  try {
    if (editing.value) await api.updateVariable(editing.value.id, definition());
    else await api.createVariable(definition());
    open.value = false;
    await load();
  } catch (error) {
    formError.value =
      error instanceof ApiError || error instanceof Error ? error.message : String(error);
  } finally {
    saving.value = false;
  }
}

// --- remove -------------------------------------------------------------------------------

const removing = ref<VariableInfo>();
/** What uses the variable being removed; undefined while loading, null if that failed. */
const uses = ref<DeviceUse[] | null>();
const USE_KINDS: Record<DeviceUse['kind'], string> = {
  dashboard: 'dashboard',
  automation: 'automation',
  script: 'script',
  scene: 'scene',
  checklist: 'checklist',
  'service-lock': 'rules',
  device: 'device',
};

async function startRemove(v: VariableInfo) {
  removing.value = v;
  uses.value = undefined;
  const found = await api.variableUsage(v.id).catch(() => null);
  if (removing.value?.id === v.id) uses.value = found;
}

async function confirmRemove() {
  if (!removing.value) return;
  try {
    await api.removeVariable(removing.value.id);
  } catch (error) {
    listError.value = error instanceof Error ? error.message : String(error);
  }
  removing.value = undefined;
  await load();
}

const buttonClass = 'h-11 rounded-lg px-4 font-semibold';
const inputClass =
  'h-11 rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent';
const smallButton = 'h-10 w-8 rounded-lg text-ink-300 hover:bg-ink-700 disabled:opacity-30';
</script>

<template>
  <main class="mx-auto flex max-w-6xl flex-col gap-6 p-6">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 class="text-2xl font-semibold">Variables</h1>
        <p class="max-w-2xl text-sm text-ink-400">
          Values Enlighten keeps for the room, such as “Walk-in music” or “Service type”. Panels
          show and set them with toggles, pickers and number widgets; dashboards and automations
          read them as <code class="font-mono text-ink-300">variable.&lt;id&gt;</code>. Values
          survive a restart.
        </p>
      </div>
      <button type="button" :class="[buttonClass, 'bg-accent text-ink-950']" @click="startAdd">
        Add variable
      </button>
    </header>

    <p v-if="loadError" class="text-live">{{ loadError }}</p>
    <p v-if="listError" class="text-live" role="alert">{{ listError }}</p>

    <div class="overflow-x-auto rounded-xl border border-ink-700 bg-ink-850">
      <table class="w-full min-w-[52rem] table-fixed text-left text-sm">
        <thead class="border-b border-ink-700 text-ink-400">
          <tr>
            <th class="w-[22%] px-4 py-3 font-medium">Variable</th>
            <th class="w-[13%] px-4 py-3 font-medium">Type</th>
            <th class="px-4 py-3 font-medium">Value</th>
            <th class="w-[12%] px-4 py-3 font-medium">Who may change</th>
            <th class="w-[12%] px-4 py-3 font-medium">Last changed</th>
            <th class="w-44 px-4 py-3"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody class="divide-y divide-ink-700">
          <tr v-if="loaded && variables.length === 0">
            <td colspan="6" class="p-6 text-center text-ink-400">
              No variables yet. Add one to switch panel features on and off or steer automations.
            </td>
          </tr>
          <tr v-for="(v, index) in variables" :key="v.id" class="align-top">
            <td class="px-4 py-3 break-words">
              <span class="block font-semibold">{{ v.name }}</span>
              <span class="block font-mono text-xs text-ink-400">variable.{{ v.id }}</span>
              <span v-if="v.formerIds.length" class="block text-xs text-ink-500">
                Also answers to {{ v.formerIds.map((f) => `variable.${f}`).join(', ') }}
              </span>
              <span v-if="v.notes" class="mt-1 block text-xs text-ink-400">{{ v.notes }}</span>
            </td>
            <td class="px-4 py-3">
              <span class="block">{{ VARIABLE_TYPE_NAMES[v.type] }}</span>
              <span class="block text-xs text-ink-400">{{ settingsOf(v) }}</span>
            </td>
            <td class="px-4 py-2" :class="{ 'opacity-60': pending(v) }">
              <button
                v-if="v.type === 'boolean'"
                type="button"
                role="switch"
                :aria-checked="valueOf(v) === true"
                :aria-label="`${v.name}: ${valueOf(v) ? 'on' : 'off'}`"
                class="h-10 rounded-lg px-4 font-semibold"
                :class="valueOf(v) ? 'bg-accent text-ink-950' : 'bg-ink-700 text-ink-200'"
                @click="setValue(v, valueOf(v) !== true)"
              >
                {{ valueOf(v) ? 'On' : 'Off' }}
              </button>
              <div v-else-if="v.type === 'number'" class="flex items-center gap-2">
                <input
                  :value="valueOf(v)"
                  type="number"
                  :min="v.min"
                  :max="v.max"
                  :step="v.step ?? 'any'"
                  :aria-label="v.name"
                  :class="[inputClass, 'h-10 w-28']"
                  @change="onNumber(v, $event)"
                  @keydown.enter="($event.target as HTMLInputElement).blur()"
                />
                <span v-if="v.unit" class="text-ink-400">{{ v.unit }}</span>
              </div>
              <select
                v-else-if="v.type === 'choice'"
                :value="valueOf(v)"
                :aria-label="v.name"
                :class="[inputClass, 'h-10 w-full']"
                @change="setValue(v, ($event.target as HTMLSelectElement).value)"
              >
                <option v-for="o in v.options" :key="o" :value="o">{{ o }}</option>
              </select>
              <input
                v-else
                :value="valueOf(v) ?? ''"
                :type="inputType(v)"
                :maxlength="v.type === 'text' ? v.maxLength : undefined"
                :aria-label="v.name"
                :placeholder="v.type === 'text' ? 'Empty' : undefined"
                :class="[inputClass, 'h-10 w-full']"
                @change="setValue(v, ($event.target as HTMLInputElement).value)"
                @keydown.enter="($event.target as HTMLInputElement).blur()"
              />
              <p v-if="failure(v)" class="mt-1 text-sm text-live" role="alert">{{ failure(v) }}</p>
            </td>
            <td class="px-4 py-3 break-words">{{ who(v) }}</td>
            <td class="px-4 py-3">
              <template v-if="v.changedAt">
                <span class="block">{{ when(v.changedAt) }}</span>
                <span class="block text-xs text-ink-400">{{ v.changedBy ?? 'the server' }}</span>
              </template>
              <span v-else class="text-ink-500">Not yet</span>
            </td>
            <td class="px-2 py-2">
              <div class="flex items-center justify-end gap-0.5">
                <button
                  type="button"
                  :class="smallButton"
                  :disabled="index === 0"
                  :aria-label="`Move ${v.name} up`"
                  @click="move(index, -1)"
                >
                  ↑
                </button>
                <button
                  type="button"
                  :class="smallButton"
                  :disabled="index === variables.length - 1"
                  :aria-label="`Move ${v.name} down`"
                  @click="move(index, 1)"
                >
                  ↓
                </button>
                <button
                  type="button"
                  class="h-10 rounded-lg px-3 text-ink-200 hover:bg-ink-700"
                  @click="startEdit(v)"
                >
                  Edit
                </button>
                <button
                  type="button"
                  class="h-10 w-8 rounded-lg text-ink-300 hover:bg-ink-700 hover:text-live"
                  :aria-label="`Remove ${v.name}`"
                  @click="startRemove(v)"
                >
                  ✕
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="text-sm text-ink-400">
      Last changed shows the panel, person or automation that set the value. Changing a variable’s
      settings keeps its value where it still fits; otherwise it goes back to its initial value.
    </p>

    <!-- Add / edit -->
    <DialogRoot v-model:open="open">
      <DialogPortal>
        <DialogOverlay class="fixed inset-0 bg-black/60" />
        <DialogContent
          class="fixed left-1/2 top-1/2 max-h-[90vh] w-[min(40rem,92vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-ink-700 bg-ink-850 p-6"
        >
          <DialogTitle class="text-xl font-semibold">
            {{ editing ? `Edit ${editing.name}` : 'Add variable' }}
          </DialogTitle>
          <DialogDescription class="mb-5 text-sm text-ink-400">
            Dashboards and automations refer to it as
            <code class="font-mono text-ink-300">variable.{{ form.id || '…' }}</code
            >.
          </DialogDescription>

          <form class="flex flex-col gap-4" @submit.prevent="save">
            <div class="grid gap-4 sm:grid-cols-2">
              <label class="flex flex-col gap-1.5">
                <span class="text-sm text-ink-300">Name</span>
                <input
                  v-model="form.name"
                  type="text"
                  maxlength="200"
                  placeholder="Walk-in music"
                  required
                  :class="inputClass"
                />
              </label>
              <label class="flex flex-col gap-1.5">
                <span class="text-sm text-ink-300">Id</span>
                <input
                  v-model="form.id"
                  type="text"
                  maxlength="64"
                  pattern="[a-z][a-z0-9_]*"
                  placeholder="walk_in_music"
                  required
                  :class="[inputClass, 'font-mono']"
                  @input="idTouched = true"
                />
              </label>
            </div>
            <div
              v-if="renaming"
              class="rounded-lg border border-pending/40 bg-pending/10 p-3 text-sm text-ink-200"
            >
              <p>
                References to <code class="font-mono">variable.{{ editing?.id }}</code> keep
                working: the old id is remembered. Update them when convenient.
              </p>
              <p v-if="renameUses === undefined" class="mt-1 text-ink-400">
                Checking what uses it…
              </p>
              <p v-else-if="renameUses === null" class="mt-1 text-ink-400">
                Couldn’t check what uses it.
              </p>
              <p v-else-if="renameUses.length === 0" class="mt-1 text-ink-400">
                No dashboard or automation uses it.
              </p>
              <p v-else class="mt-1">
                Used by
                {{ renameUses.map((u) => `${u.name} (${USE_KINDS[u.kind]})`).join(', ') }}.
              </p>
            </div>

            <label class="flex flex-col gap-1.5">
              <span class="text-sm text-ink-300">Type</span>
              <select v-model="form.type" :class="inputClass">
                <option v-for="t in VARIABLE_TYPES" :key="t" :value="t">
                  {{ VARIABLE_TYPE_NAMES[t] }}
                </option>
              </select>
              <span v-if="typeChanged" class="text-sm text-pending">
                A new type starts again from its initial value, and widgets made for the old type
                stop working with it.
              </span>
            </label>

            <!-- The type's own settings -->
            <div v-if="form.type === 'number'" class="grid gap-4 sm:grid-cols-3">
              <label class="flex flex-col gap-1.5">
                <span class="text-sm text-ink-300">Minimum</span>
                <input v-model="form.min" type="number" step="any" required :class="inputClass" />
              </label>
              <label class="flex flex-col gap-1.5">
                <span class="text-sm text-ink-300">Maximum</span>
                <input v-model="form.max" type="number" step="any" required :class="inputClass" />
              </label>
              <label class="flex flex-col gap-1.5">
                <span class="text-sm text-ink-300">Step</span>
                <input
                  v-model="form.step"
                  type="number"
                  step="any"
                  min="0"
                  placeholder="Any"
                  :class="inputClass"
                />
              </label>
              <label class="flex flex-col gap-1.5">
                <span class="text-sm text-ink-300">Unit</span>
                <input
                  v-model="form.unit"
                  type="text"
                  maxlength="20"
                  placeholder="people, %, s"
                  :class="inputClass"
                />
              </label>
              <label class="flex flex-col gap-1.5 sm:col-span-2">
                <span class="text-sm text-ink-300">Panels show it as</span>
                <select v-model="form.mode" :class="inputClass">
                  <option value="">− and + buttons</option>
                  <option value="slider">A slider</option>
                </select>
              </label>
            </div>
            <div v-else-if="form.type === 'text'" class="grid gap-4 sm:grid-cols-2">
              <label class="flex flex-col gap-1.5">
                <span class="text-sm text-ink-300">Longest</span>
                <input
                  v-model="form.maxLength"
                  type="number"
                  min="1"
                  max="4000"
                  placeholder="4000 characters"
                  :class="inputClass"
                />
              </label>
              <label class="flex flex-col gap-1.5">
                <span class="text-sm text-ink-300">Pattern (optional)</span>
                <input
                  v-model="form.pattern"
                  type="text"
                  maxlength="500"
                  placeholder="e.g. [A-Z]{3}"
                  :class="[inputClass, 'font-mono']"
                />
              </label>
            </div>
            <label v-else-if="form.type === 'choice'" class="flex flex-col gap-1.5">
              <span class="text-sm text-ink-300">Options, one per line</span>
              <textarea
                v-model="form.options"
                rows="4"
                required
                placeholder="Sunday&#10;Youth&#10;Special event"
                class="rounded-lg border border-ink-600 bg-ink-900 p-3 outline-none focus:border-accent"
              />
              <span class="text-sm text-ink-400">
                The value is the option as written:
                <code class="font-mono"
                  >state('variable.{{ form.id || 'x' }}') == '{{
                    choiceOptions[0] ?? 'Sunday'
                  }}'</code
                >
              </span>
            </label>
            <fieldset v-else-if="form.type === 'datetime'" class="flex gap-6">
              <label class="flex items-center gap-2">
                <input v-model="form.hasDate" type="checkbox" class="h-5 w-5" /> Date
              </label>
              <label class="flex items-center gap-2">
                <input v-model="form.hasTime" type="checkbox" class="h-5 w-5" /> Time of day
              </label>
            </fieldset>

            <label v-if="form.type === 'boolean'" class="flex items-center gap-2">
              <input v-model="form.initialOn" type="checkbox" class="h-5 w-5" />
              <span class="text-sm text-ink-300">Starts on</span>
            </label>
            <label v-else class="flex flex-col gap-1.5">
              <span class="text-sm text-ink-300">Initial value (optional)</span>
              <select v-if="form.type === 'choice'" v-model="form.initial" :class="inputClass">
                <option value="">The first option</option>
                <option v-for="o in choiceOptions" :key="o" :value="o">{{ o }}</option>
              </select>
              <input
                v-else
                v-model="form.initial"
                :type="
                  form.type === 'number'
                    ? 'number'
                    : form.type === 'datetime'
                      ? !form.hasDate
                        ? 'time'
                        : form.hasTime
                          ? 'datetime-local'
                          : 'date'
                      : 'text'
                "
                step="any"
                :class="inputClass"
              />
              <span class="text-sm text-ink-400">
                Where a new variable starts, and what it goes back to when new settings rule its
                value out.
              </span>
            </label>

            <label class="flex flex-col gap-1.5">
              <span class="text-sm text-ink-300">Who may change it from a panel</span>
              <select v-model="form.change" :class="inputClass">
                <option value="anyone">Anyone: every panel and signed-in person</option>
                <option value="technicians">Technicians and admins who are signed in</option>
                <option value="admins">Admins only</option>
                <option value="panels">These panels (and admins)</option>
              </select>
              <span class="text-sm text-ink-400">
                Others see it greyed out. Automations and scripts can always change it, and the
                service lock still applies.
              </span>
            </label>
            <div v-if="form.change === 'panels'" class="flex flex-col gap-2">
              <p v-if="panelChoices.length === 0" class="text-sm text-ink-400">
                No panels adopted yet.
              </p>
              <label v-for="name in panelChoices" :key="name" class="flex items-center gap-2">
                <input
                  type="checkbox"
                  class="h-5 w-5"
                  :checked="form.panels.includes(name)"
                  @change="togglePanel(name)"
                />
                {{ name }}
              </label>
            </div>

            <label class="flex flex-col gap-1.5">
              <span class="text-sm text-ink-300">Notes (optional)</span>
              <input
                v-model="form.notes"
                type="text"
                maxlength="2000"
                placeholder="What it is for"
                :class="inputClass"
              />
            </label>

            <p v-if="formError" class="text-sm whitespace-pre-line text-live" role="alert">
              {{ formError }}
            </p>
            <div class="mt-2 flex justify-end gap-2">
              <DialogClose :class="[buttonClass, 'bg-ink-700']">Cancel</DialogClose>
              <button
                type="submit"
                :class="[buttonClass, 'bg-accent text-ink-950 disabled:opacity-50']"
                :disabled="saving"
              >
                {{ editing ? 'Save' : 'Add' }}
              </button>
            </div>
          </form>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>

    <!-- Remove -->
    <DialogRoot
      :open="removing !== undefined"
      @update:open="(value: boolean) => !value && (removing = undefined)"
    >
      <DialogPortal>
        <DialogOverlay class="fixed inset-0 bg-black/60" />
        <DialogContent
          class="fixed left-1/2 top-1/2 w-[min(28rem,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-ink-700 bg-ink-850 p-6"
        >
          <DialogTitle class="text-xl font-semibold">Remove {{ removing?.name }}?</DialogTitle>
          <DialogDescription class="mt-2 text-sm text-ink-300">
            Its value is lost and widgets bound to it show “Not set up”. This cannot be undone.
          </DialogDescription>
          <div class="mt-4 text-sm text-ink-300">
            <p v-if="uses === undefined" class="text-ink-400">Checking what uses it…</p>
            <p v-else-if="uses === null" class="text-pending">
              Couldn’t check which dashboards and automations use it.
            </p>
            <p v-else-if="uses.length === 0">No dashboard or automation uses it.</p>
            <template v-else>
              <p class="text-pending">These use it, and those parts will stop working:</p>
              <ul class="mt-2 max-h-48 list-disc overflow-y-auto pl-5">
                <li v-for="use in uses" :key="`${use.kind}:${use.name}`">
                  {{ use.name }} <span class="text-ink-400">({{ USE_KINDS[use.kind] }})</span>
                </li>
              </ul>
            </template>
          </div>
          <div class="mt-6 flex justify-end gap-2">
            <DialogClose :class="[buttonClass, 'bg-ink-700']">Cancel</DialogClose>
            <button
              type="button"
              :class="[buttonClass, 'bg-live text-white']"
              @click="confirmRemove"
            >
              Remove
            </button>
          </div>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
  </main>
</template>
