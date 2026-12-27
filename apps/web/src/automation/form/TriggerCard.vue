<script setup lang="ts">
/** One trigger: what starts the automation (or what a wait waits for), with its type's fields. */
import { computed, useId } from 'vue';
import { EVENT_FILTERS, MidiEventTypes, WEEKDAYS_SHORT } from './fieldData.ts';
import { useForm } from './context.ts';
import EntitiesField from './fields/EntitiesField.vue';
import JexlField from './fields/JexlField.vue';
import PlainField from './fields/PlainField.vue';
import SegField from './fields/SegField.vue';
import FormCard, { type CardControls } from './FormCard.vue';
import FormField from './FormField.vue';
import NotesField from './fields/NotesField.vue';
import {
  isInclude,
  isObj,
  newTrigger,
  TRIGGER_LABEL,
  TRIGGER_TYPES,
  triggerSummary,
  type Obj,
  type Path,
} from './model.ts';

const props = defineProps<{ trigger: unknown; path: Path; controls?: CardControls }>();
const emit = defineEmits<{ update: [value: unknown] }>();
const form = useForm();
const listId = useId();

const t = computed<Obj>(() => (isObj(props.trigger) ? props.trigger : {}));
const type = computed(() => String(t.value.trigger ?? ''));
const known = computed(() => type.value in TRIGGER_LABEL && !isInclude(props.trigger));

function set(key: string, value: unknown) {
  const next: Obj = { ...t.value, [key]: value };
  if (value === undefined || value === '') delete next[key];
  emit('update', next);
}
function changeType(next: string) {
  const { notes, enabled } = t.value;
  const entity = t.value.entity;
  const fresh = newTrigger(next);
  if (entity && 'entity' in fresh) fresh.entity = entity;
  emit('update', {
    ...(notes ? { notes } : {}),
    ...fresh,
    ...(enabled === false ? { enabled } : {}),
  });
}

const devices = computed(() => [
  ...new Set(
    form.refs.value
      .map((r) => r.ref.split('/'))
      .filter((p) => p.length === 2)
      .map((p) => p[0]!),
  ),
]);
const filterKeys = computed(() =>
  type.value in EVENT_FILTERS
    ? Object.keys(EVENT_FILTERS[type.value as keyof typeof EVENT_FILTERS])
    : [],
);
const FIELD_KEYS = [
  'notes',
  'enabled',
  'trigger',
  'entity',
  'value',
  'from',
  'to',
  'not_from',
  'not_to',
  'above',
  'below',
  'for',
  'at',
  'weekday',
  'value_template',
  'device',
];
</script>

<template>
  <FormCard
    :path="path"
    :kind="TRIGGER_LABEL[type] ?? 'Trigger'"
    :summary="triggerSummary(trigger)"
    :controls="controls"
    :off="t.enabled === false"
    :field-keys="[...FIELD_KEYS, ...filterKeys]"
  >
    <template #default="{ problems }">
      <p v-if="isInclude(trigger)" class="ed-hint">
        Included from {{ trigger.$include }}. Edit that file to change it.
      </p>
      <template v-else>
        <div class="af-row">
          <FormField label="When" class="flex-1">
            <select
              class="ed-input"
              :value="type"
              aria-label="Trigger type"
              @change="changeType(($event.target as HTMLSelectElement).value)"
            >
              <option v-if="!known" :value="type">{{ type || 'choose' }}</option>
              <option v-for="[value, label] in TRIGGER_TYPES" :key="value" :value="value">
                {{ label }}
              </option>
            </select>
          </FormField>
          <FormField label="This trigger">
            <SegField
              :model-value="t.enabled === false ? false : undefined"
              :options="[[false, 'Off']]"
              unset="On"
              @update:model-value="set('enabled', $event)"
            />
          </FormField>
        </div>

        <FormField
          v-if="
            'entity' in t || ['state', 'numeric_state', 'midi', 'dmx', 'rosstalk'].includes(type)
          "
          label="Entity"
          name="entity"
          :at="path"
          :problems="problems"
        >
          <EntitiesField
            :model-value="t.entity"
            :capabilities="filterKeys.length ? [type] : undefined"
            @update:model-value="set('entity', $event)"
          />
        </FormField>

        <template v-if="type === 'state' || type === 'numeric_state'">
          <FormField
            label="Value"
            name="value"
            :at="path"
            :problems="problems"
            hint="Empty: the entity's main value. Or a path such as mute.muted or level.value."
          >
            <PlainField :model-value="t.value" mono @update:model-value="set('value', $event)" />
          </FormField>
          <div v-if="type === 'state'" class="af-grid">
            <FormField label="To" name="to" :at="path" :problems="problems">
              <PlainField
                kind="values"
                :model-value="t.to"
                placeholder="any change"
                @update:model-value="set('to', $event)"
              />
            </FormField>
            <FormField label="From" name="from" :at="path" :problems="problems">
              <PlainField
                kind="values"
                :model-value="t.from"
                @update:model-value="set('from', $event)"
              />
            </FormField>
            <FormField label="Not to" name="not_to" :at="path" :problems="problems">
              <PlainField
                kind="values"
                :model-value="t.not_to"
                @update:model-value="set('not_to', $event)"
              />
            </FormField>
            <FormField label="Not from" name="not_from" :at="path" :problems="problems">
              <PlainField
                kind="values"
                :model-value="t.not_from"
                @update:model-value="set('not_from', $event)"
              />
            </FormField>
          </div>
          <div v-else class="af-grid">
            <FormField label="Above" name="above" :at="path" :problems="problems">
              <PlainField
                kind="number"
                :model-value="t.above"
                @update:model-value="set('above', $event)"
              />
            </FormField>
            <FormField label="Below" name="below" :at="path" :problems="problems">
              <PlainField
                kind="number"
                :model-value="t.below"
                @update:model-value="set('below', $event)"
              />
            </FormField>
          </div>
        </template>

        <template v-if="type === 'time'">
          <FormField
            label="At"
            name="at"
            :at="path"
            :problems="problems"
            hint="24-hour, e.g. 07:00. A comma between several times."
          >
            <PlainField
              kind="list"
              mono
              :model-value="t.at"
              @update:model-value="set('at', $event)"
            />
          </FormField>
          <FormField
            label="On"
            name="weekday"
            :at="path"
            :problems="problems"
            hint="None: every day."
          >
            <SegField
              many
              :model-value="t.weekday"
              :options="WEEKDAYS_SHORT"
              @update:model-value="set('weekday', $event)"
            />
          </FormField>
        </template>

        <FormField
          v-if="type === 'template'"
          label="Expression"
          name="value_template"
          template
          :at="path"
          :problems="problems"
          hint="Fires when this turns true."
        >
          <JexlField
            whole
            :model-value="t.value_template"
            @update:model-value="set('value_template', $event)"
          />
        </FormField>

        <template v-if="type === 'device'">
          <FormField label="Device" name="device" :at="path" :problems="problems">
            <input
              class="ed-input mono"
              :list="listId"
              :value="t.device ?? ''"
              @change="set('device', ($event.target as HTMLInputElement).value.trim())"
            />
            <datalist :id="listId">
              <option v-for="d in devices" :key="d" :value="d" />
            </datalist>
          </FormField>
          <FormField label="When it" name="to" :at="path" :problems="problems">
            <SegField
              :model-value="t.to"
              :options="[
                ['connected', 'Connects'],
                ['disconnected', 'Disconnects'],
                ['problem', 'Has a problem'],
              ]"
              @update:model-value="set('to', $event)"
            />
          </FormField>
        </template>

        <div v-if="filterKeys.length" class="af-grid">
          <FormField
            v-for="key in filterKeys"
            :key="key"
            :label="key"
            :name="key"
            :at="path"
            :problems="problems"
            :hint="type === 'midi' && key === 'type' ? MidiEventTypes.join(', ') : undefined"
          >
            <PlainField
              kind="values"
              :model-value="t[key]"
              @update:model-value="set(key, $event)"
            />
          </FormField>
        </div>

        <FormField
          v-if="['state', 'numeric_state', 'template', 'device'].includes(type)"
          label="For"
          name="for"
          :at="path"
          :problems="problems"
          hint="Only once it has held this long."
        >
          <PlainField
            kind="duration"
            :model-value="t.for"
            @update:model-value="set('for', $event)"
          />
        </FormField>

        <NotesField :model-value="t.notes" @update:model-value="set('notes', $event)" />
      </template>
    </template>
  </FormCard>
</template>
