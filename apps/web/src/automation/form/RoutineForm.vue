<script setup lang="ts">
/** One automation or script: its name and run mode, then its triggers, conditions and steps. */
import { computed } from 'vue';
import { useRooms } from '../../lib/rooms.ts';
import ConditionList from './ConditionList.vue';
import { useForm } from './context.ts';
import { MODE_HINT, MODES } from './fieldData.ts';
import NotesField from './fields/NotesField.vue';
import PlainField from './fields/PlainField.vue';
import SegField from './fields/SegField.vue';
import FormField from './FormField.vue';
import StepList from './StepList.vue';
import TriggerList from './TriggerList.vue';
import { isInclude, isObj, type Obj, type Path } from './model.ts';

const props = defineProps<{ value: unknown; path: Path; inList?: boolean }>();
const emit = defineEmits<{ update: [value: Obj] }>();
const form = useForm();
const rooms = useRooms();

const r = computed<Obj>(() => (isObj(props.value) ? props.value : {}));
const automation = computed(() => form.kind === 'automation');
const stepsKey = computed(() => (automation.value ? 'actions' : 'sequence'));
const problems = computed(() => form.problemsAt(props.path));
/** Problems about the routine itself rather than one of its cards. */
const own = (key: string) => problems.value.filter((p) => p.path?.[props.path.length] === key);
const general = computed(() =>
  problems.value.filter((p) => {
    const key = p.path?.[props.path.length];
    return typeof key !== 'string' || !SHOWN.includes(key);
  }),
);
const SHOWN = [
  'alias',
  'id',
  'description',
  'room',
  'mode',
  'max',
  'initial_state',
  'icon',
  'notes',
];

function set(key: string, value: unknown) {
  const next: Obj = { ...r.value, [key]: value };
  if (value === undefined || value === '') delete next[key];
  emit('update', next);
}
</script>

<template>
  <div class="space-y-4">
    <ul v-if="general.length" class="af-problems">
      <li v-for="(p, i) in general" :key="i" :class="p.severity">{{ p.message }}</li>
    </ul>
    <div class="af-panel space-y-3">
      <div class="af-row">
        <FormField label="Name" class="flex-1" :at="path" :problems="problems" name="alias">
          <PlainField
            :model-value="r.alias"
            :placeholder="automation ? 'Rack too hot' : 'Room off'"
            label="Name"
            @update:model-value="set('alias', $event)"
          />
        </FormField>
        <FormField
          v-if="inList || r.id !== undefined"
          label="Id"
          :at="path"
          :problems="problems"
          name="id"
        >
          <PlainField mono :model-value="r.id" @update:model-value="set('id', $event)" />
        </FormField>
      </div>
      <FormField label="Description" :at="path" :problems="problems" name="description">
        <PlainField
          kind="multiline"
          :model-value="r.description"
          @update:model-value="set('description', $event)"
        />
      </FormField>
      <FormField
        v-if="rooms.list.length || r.room !== undefined"
        label="Room"
        :at="path"
        :problems="problems"
        name="room"
        hint="Where the building overview shows it. Organisation only: it can control any room."
      >
        <select
          class="ed-input"
          aria-label="Room"
          :value="r.room ?? ''"
          @change="set('room', ($event.target as HTMLSelectElement).value || undefined)"
        >
          <option value="">none</option>
          <option v-for="room in rooms.list" :key="room.id" :value="room.id">
            {{ room.name }}
          </option>
          <option
            v-if="typeof r.room === 'string' && !rooms.list.some((x) => x.id === r.room)"
            :value="r.room"
          >
            {{ r.room }} (no such room)
          </option>
        </select>
      </FormField>
      <div class="af-row">
        <FormField
          label="Started again while running"
          :at="path"
          :problems="problems"
          name="mode"
          :hint="MODE_HINT[String(r.mode ?? 'single')]"
        >
          <SegField
            :model-value="r.mode ?? 'single'"
            :options="MODES"
            @update:model-value="set('mode', $event === 'single' ? undefined : $event)"
          />
        </FormField>
        <FormField
          v-if="r.mode === 'queued' || r.mode === 'parallel'"
          label="At most"
          :at="path"
          :problems="problems"
          name="max"
        >
          <PlainField
            kind="number"
            :model-value="r.max"
            placeholder="10"
            @update:model-value="set('max', $event)"
          />
        </FormField>
      </div>
      <FormField
        v-if="automation"
        label="When first loaded"
        :at="path"
        :problems="problems"
        name="initial_state"
        hint="After that, the server remembers whether it was switched on or off."
      >
        <SegField
          :model-value="r.initial_state === false ? false : undefined"
          unset="Enabled"
          :options="[[false, 'Disabled']]"
          @update:model-value="set('initial_state', $event)"
        />
      </FormField>
      <FormField v-else label="Icon" :at="path" :problems="problems" name="icon">
        <PlainField mono :model-value="r.icon" @update:model-value="set('icon', $event)" />
      </FormField>
      <NotesField :model-value="r.notes" @update:model-value="set('notes', $event)" />
      <p v-for="p in own('editor')" :key="p.message" class="ed-error">{{ p.message }}</p>
    </div>

    <template v-if="automation">
      <section class="af-section">
        <h2>When</h2>
        <p class="ed-hint">Any of these starts it.</p>
        <p v-if="isInclude(r.triggers)" class="ed-hint">
          Included from {{ (r.triggers as { $include: string }).$include }}.
        </p>
        <TriggerList
          v-else
          :value="r.triggers"
          :path="[...path, 'triggers']"
          @update="set('triggers', $event)"
        />
      </section>
      <section class="af-section">
        <h2>Only if</h2>
        <p class="ed-hint">All of these must hold, or nothing runs. None: always.</p>
        <p v-if="isInclude(r.conditions)" class="ed-hint">
          Included from {{ (r.conditions as { $include: string }).$include }}.
        </p>
        <ConditionList
          v-else
          :value="r.conditions"
          :path="[...path, 'conditions']"
          @update="set('conditions', $event.length ? $event : undefined)"
        />
      </section>
    </template>
    <section class="af-section">
      <h2>{{ automation ? 'Then' : 'Steps' }}</h2>
      <p class="ed-hint">In order, each once the one before is done.</p>
      <p v-if="isInclude(r[stepsKey])" class="ed-hint">
        Included from {{ (r[stepsKey] as { $include: string }).$include }}. Edit that file to change
        them.
      </p>
      <StepList
        v-else
        :value="r[stepsKey]"
        :path="[...path, stepsKey]"
        top-level
        @update="set(stepsKey, $event)"
      />
    </section>
  </div>
</template>
