<script setup lang="ts">
/**
 * One step of a routine, with the fields of its kind: a command, a wait, a job for a person, a
 * branch with steps of its own, and so on. What every step takes (name, id, off, carry on after
 * an error, run beside the others) is under "More".
 */
import { computed, ref, useId } from 'vue';
import CommandFields from './CommandFields.vue';
import ConditionFields from './ConditionFields.vue';
import ConditionList from './ConditionList.vue';
import { useForm } from './context.ts';
import CardList from './CardList.vue';
import JexlField from './fields/JexlField.vue';
import NotesField from './fields/NotesField.vue';
import PlainField from './fields/PlainField.vue';
import SegField from './fields/SegField.vue';
import FormCard, { type CardControls } from './FormCard.vue';
import FormField from './FormField.vue';
import StepList from './StepList.vue';
import TriggerList from './TriggerList.vue';
import WaitFields from './WaitFields.vue';
import YamlField from '../../editor/fields/YamlField.vue';
import {
  asList,
  isInclude,
  isObj,
  newStep,
  STEP_KINDS,
  STEP_LABEL,
  stepKind,
  stepSummary,
  stepTitle,
  type Obj,
  type Path,
  type StepKind,
} from './model.ts';

const props = defineProps<{
  step: unknown;
  path: Path;
  siblings: unknown[];
  index: number;
  topLevel: boolean;
  controls?: CardControls;
}>();
const emit = defineEmits<{ update: [value: unknown] }>();
const form = useForm();
const helpList = useId();
const sceneList = useId();

const s = computed<Obj>(() => (isObj(props.step) ? props.step : {}));
const kind = computed<StepKind>(() => stepKind(props.step));

function set(key: string, value: unknown) {
  const next: Obj = { ...s.value, [key]: value };
  if (value === undefined || value === '') delete next[key];
  emit('update', next);
}
function patch(changes: Obj) {
  const next: Obj = { ...s.value, ...changes };
  for (const [k, v] of Object.entries(changes)) if (v === undefined) delete next[k];
  emit('update', next);
}

/** Keys every step has, kept when its kind changes. */
const COMMON = ['notes', 'id', 'alias', 'enabled', 'continue_on_error', 'after'];
function changeKind(next: StepKind) {
  const keep = Object.fromEntries(COMMON.flatMap((k) => (k in s.value ? [[k, s.value[k]]] : [])));
  const { notes, id, alias, ...rest } = keep;
  emit('update', {
    ...(notes !== undefined ? { notes } : {}),
    ...(id !== undefined ? { id } : {}),
    ...(alias !== undefined ? { alias } : {}),
    ...newStep(next),
    ...rest,
  });
}

const more = ref(
  s.value.enabled === false ||
    s.value.continue_on_error !== undefined ||
    s.value.after !== undefined ||
    s.value.id !== undefined,
);

/** Earlier top-level steps' ids, for `after`. */
const earlierIds = computed(() =>
  props.siblings
    .slice(0, props.index)
    .flatMap((x) => (isObj(x) && typeof x.id === 'string' ? [x.id] : [])),
);
const afterMode = computed(() =>
  s.value.after === undefined ? 'order' : asList(s.value.after).length === 0 ? 'start' : 'after',
);

const scripts = computed(() => form.refs.value.filter((r) => r.ref.startsWith('script.')));
const scenes = computed(() => form.refs.value.filter((r) => r.ref.startsWith('scene.')));
const scriptRef = computed(() =>
  isObj(s.value.target) && typeof s.value.target.entity === 'string' ? s.value.target.entity : '',
);

// ---------- Choose ----------
const options = computed(() => asList(s.value.choose));
function setOption(i: number, key: string, value: unknown) {
  const list = [...options.value] as Obj[];
  const next: Obj = { ...(isObj(list[i]) ? list[i] : {}), [key]: value };
  if (value === undefined || value === '') delete next[key];
  list[i] = next;
  set('choose', list);
}

// ---------- Repeat ----------
const repeat = computed<Obj>(() => (isObj(s.value.repeat) ? s.value.repeat : {}));
const repeatMode = computed(() =>
  repeat.value.while !== undefined ? 'while' : repeat.value.until !== undefined ? 'until' : 'count',
);
function setRepeat(key: string, value: unknown) {
  const next: Obj = { ...repeat.value, [key]: value };
  if (value === undefined) delete next[key];
  set('repeat', next);
}
function repeatBy(mode: string) {
  const { sequence } = repeat.value;
  set('repeat', mode === 'count' ? { count: 2, sequence } : { [mode]: [], sequence });
}

const FIELDS = [
  ...COMMON,
  'action',
  'target',
  'data',
  'scene',
  'delay',
  'wait_template',
  'timeout',
  'on_timeout',
  'retries',
  'retry_from',
  'continue_on_timeout',
  'manual',
  'help',
  'until',
  'optional',
  'stop',
  'error',
  'value_template',
  'entity',
  'state',
];
</script>

<template>
  <FormCard
    :path="path"
    :kind="STEP_LABEL[kind]!"
    :title="stepTitle(step) !== STEP_LABEL[kind] ? stepTitle(step) : undefined"
    :summary="stepSummary(step)"
    :controls="controls"
    :off="s.enabled === false"
    :field-keys="FIELDS"
  >
    <template #default="{ problems }">
      <p v-if="isInclude(step)" class="ed-hint">
        Included from {{ step.$include }}. Edit that file to change it.
      </p>
      <template v-else>
        <div class="af-row">
          <FormField label="Step" class="af-kind-field">
            <select
              class="ed-input"
              aria-label="Kind of step"
              :value="kind"
              @change="changeKind(($event.target as HTMLSelectElement).value as StepKind)"
            >
              <option v-if="kind === 'unknown'" value="unknown">Other (YAML)</option>
              <option v-for="[value, label] in STEP_KINDS" :key="value" :value="value">
                {{ label }}
              </option>
            </select>
          </FormField>
          <FormField label="Name" class="flex-1" name="alias" :at="path" :problems="problems">
            <PlainField
              :model-value="s.alias"
              placeholder="shown on the progress screen and in logs"
              @update:model-value="set('alias', $event)"
            />
          </FormField>
        </div>

        <!-- Commands -->
        <CommandFields
          v-if="kind === 'action'"
          :step="s"
          :path="path"
          :problems="problems"
          @update="emit('update', $event)"
        />

        <FormField
          v-else-if="kind === 'script'"
          label="Script"
          name="target"
          :at="path"
          :problems="problems"
        >
          <select
            class="ed-input"
            aria-label="Script"
            :value="scriptRef"
            @change="set('target', { entity: ($event.target as HTMLSelectElement).value })"
          >
            <option v-if="!scripts.some((x) => x.ref === scriptRef)" :value="scriptRef">
              {{ scriptRef === 'script.' ? 'choose a script' : scriptRef }}
            </option>
            <option v-for="x in scripts" :key="x.ref" :value="x.ref">
              {{ x.name }} ({{ x.ref }})
            </option>
          </select>
        </FormField>

        <FormField
          v-else-if="kind === 'scene'"
          label="Scene"
          name="scene"
          :at="path"
          :problems="problems"
        >
          <input
            class="ed-input mono"
            :list="sceneList"
            :value="s.scene ?? ''"
            placeholder="scene.walk_in"
            @change="set('scene', ($event.target as HTMLInputElement).value.trim())"
          />
          <datalist :id="sceneList">
            <option v-for="x in scenes" :key="x.ref" :value="x.ref">{{ x.name }}</option>
          </datalist>
        </FormField>

        <FormField
          v-else-if="kind === 'delay'"
          label="How long"
          name="delay"
          :at="path"
          :problems="problems"
        >
          <PlainField
            kind="duration"
            :model-value="s.delay"
            @update:model-value="set('delay', $event)"
          />
        </FormField>

        <!-- Waits -->
        <template v-else-if="kind === 'wait_template'">
          <FormField
            label="Until this is true"
            name="wait_template"
            template
            :at="path"
            :problems="problems"
          >
            <JexlField
              whole
              :model-value="s.wait_template"
              @update:model-value="set('wait_template', $event)"
            />
          </FormField>
          <WaitFields
            :step="s"
            :path="path"
            :problems="problems"
            :siblings="siblings"
            :index="index"
            :top-level="topLevel"
            @update="emit('update', $event)"
          />
        </template>
        <template v-else-if="kind === 'wait_for_trigger'">
          <FormField label="Until one of these happens">
            <TriggerList
              :value="s.wait_for_trigger"
              :path="[...path, 'wait_for_trigger']"
              @update="set('wait_for_trigger', $event)"
            />
          </FormField>
          <WaitFields
            :step="s"
            :path="path"
            :problems="problems"
            :siblings="siblings"
            :index="index"
            :top-level="topLevel"
            @update="emit('update', $event)"
          />
        </template>

        <!-- A person's job -->
        <template v-else-if="kind === 'manual'">
          <FormField label="What to do" name="manual" :at="path" :problems="problems">
            <PlainField
              :model-value="s.manual"
              placeholder="Switch on the video rack"
              @update:model-value="set('manual', $event)"
            />
          </FormField>
          <FormField
            label="Guide"
            name="help"
            :at="path"
            :problems="problems"
            hint="The help topic that shows how; #tab opens it at a tab."
          >
            <input
              class="ed-input mono"
              :list="helpList"
              :value="s.help ?? ''"
              placeholder="equipment/video-rack#turn-on"
              @change="set('help', ($event.target as HTMLInputElement).value.trim())"
            />
            <datalist :id="helpList">
              <option v-for="t in form.helpTopics.value" :key="t.id" :value="t.id">
                {{ t.title }}
              </option>
            </datalist>
          </FormField>
          <FormField
            label="Ticks itself off when"
            name="until"
            template
            :at="path"
            :problems="problems"
            hint="Optional. Without it, a person ticks it."
          >
            <JexlField whole :model-value="s.until" @update:model-value="set('until', $event)" />
          </FormField>
          <FormField label="The run" name="optional" :at="path" :problems="problems">
            <SegField
              :model-value="s.optional"
              unset="Waits for it"
              :options="[[true, 'Can end without it']]"
              @update:model-value="set('optional', $event)"
            />
          </FormField>
        </template>

        <!-- Flow -->
        <template v-else-if="kind === 'condition'">
          <p class="ed-hint">The run stops here, quietly, unless this holds.</p>
          <ConditionFields
            :condition="s"
            :path="path"
            :problems="problems"
            @update="emit('update', $event)"
          />
        </template>

        <template v-else-if="kind === 'if'">
          <FormField label="If all of these hold">
            <ConditionList :value="s.if" :path="[...path, 'if']" @update="set('if', $event)" />
          </FormField>
          <FormField label="Then">
            <StepList :value="s.then" :path="[...path, 'then']" @update="set('then', $event)" />
          </FormField>
          <FormField v-if="s.else !== undefined" label="Else">
            <StepList :value="s.else" :path="[...path, 'else']" @update="set('else', $event)" />
            <button type="button" class="af-link" @click="set('else', undefined)">
              Remove else
            </button>
          </FormField>
          <button v-else type="button" class="af-link" @click="set('else', [])">+ Else</button>
        </template>

        <template v-else-if="kind === 'choose'">
          <FormField label="The first option whose conditions hold runs">
            <CardList
              :items="options"
              :path="[...path, 'choose']"
              :options="[['option', 'Option']]"
              add-label="Add option"
              :create="() => ({ conditions: [], sequence: [] })"
              @update="set('choose', $event)"
            >
              <template #default="{ item, index: i, path: at, controls: c }">
                <FormCard
                  :path="at"
                  kind="Option"
                  :title="isObj(item) && typeof item.alias === 'string' ? item.alias : `${i + 1}`"
                  :controls="c"
                  :field-keys="['alias', 'notes']"
                >
                  <template #default="{ problems: optionProblems }">
                    <FormField label="Name" name="alias" :at="at" :problems="optionProblems">
                      <PlainField
                        :model-value="isObj(item) ? item.alias : undefined"
                        placeholder="optional"
                        @update:model-value="setOption(i, 'alias', $event)"
                      />
                    </FormField>
                    <FormField label="When all of these hold">
                      <ConditionList
                        :value="isObj(item) ? item.conditions : undefined"
                        :path="[...at, 'conditions']"
                        @update="setOption(i, 'conditions', $event)"
                      />
                    </FormField>
                    <FormField label="Run">
                      <StepList
                        :value="isObj(item) ? item.sequence : undefined"
                        :path="[...at, 'sequence']"
                        @update="setOption(i, 'sequence', $event)"
                      />
                    </FormField>
                    <NotesField
                      :model-value="isObj(item) ? item.notes : undefined"
                      @update:model-value="setOption(i, 'notes', $event)"
                    />
                  </template>
                </FormCard>
              </template>
            </CardList>
          </FormField>
          <FormField v-if="s.default !== undefined" label="Otherwise">
            <StepList
              :value="s.default"
              :path="[...path, 'default']"
              @update="set('default', $event)"
            />
          </FormField>
          <button v-else type="button" class="af-link" @click="set('default', [])">
            + Otherwise
          </button>
        </template>

        <template v-else-if="kind === 'repeat'">
          <FormField label="Repeat">
            <SegField
              :model-value="repeatMode"
              :options="[
                ['count', 'A number of times'],
                ['while', 'While…'],
                ['until', 'Until…'],
              ]"
              @update:model-value="repeatBy(String($event))"
            />
          </FormField>
          <FormField
            v-if="repeatMode === 'count'"
            label="Times"
            name="repeat"
            :at="path"
            :problems="problems"
          >
            <PlainField
              kind="number"
              :model-value="repeat.count"
              @update:model-value="setRepeat('count', $event)"
            />
          </FormField>
          <FormField
            v-else
            :label="repeatMode === 'while' ? 'While all of these hold' : 'Until all of these hold'"
          >
            <ConditionList
              :value="repeat[repeatMode]"
              :path="[...path, 'repeat', repeatMode]"
              @update="setRepeat(repeatMode, $event)"
            />
          </FormField>
          <FormField label="Steps">
            <StepList
              :value="repeat.sequence"
              :path="[...path, 'repeat', 'sequence']"
              @update="setRepeat('sequence', $event)"
            />
          </FormField>
        </template>

        <FormField
          v-else-if="kind === 'parallel'"
          label="All at once"
          hint="Each runs beside the others. For several steps in order within one, use a group."
        >
          <StepList
            :value="s.parallel"
            :path="[...path, 'parallel']"
            @update="set('parallel', $event)"
          />
        </FormField>

        <FormField v-else-if="kind === 'sequence'" label="Steps, in order">
          <StepList
            :value="s.sequence"
            :path="[...path, 'sequence']"
            @update="set('sequence', $event)"
          />
        </FormField>

        <template v-else-if="kind === 'stop'">
          <FormField label="Why" name="stop" :at="path" :problems="problems">
            <PlainField :model-value="s.stop" @update:model-value="patch({ stop: $event ?? '' })" />
          </FormField>
          <FormField label="The run ends as" name="error" :at="path" :problems="problems">
            <SegField
              :model-value="s.error"
              unset="Done"
              :options="[[true, 'Failed']]"
              @update:model-value="set('error', $event)"
            />
          </FormField>
        </template>

        <FormField v-else label="As YAML" hint="The form doesn't know this kind of step.">
          <YamlField :model-value="step" @update:model-value="emit('update', $event)" />
        </FormField>

        <!-- What every step takes -->
        <button type="button" class="af-link" :aria-expanded="more" @click="more = !more">
          {{ more ? '▾' : '▸' }} More
        </button>
        <div v-if="more" class="af-more">
          <div class="af-grid">
            <FormField label="This step" name="enabled" :at="path" :problems="problems">
              <SegField
                :model-value="s.enabled === false ? false : undefined"
                :options="[[false, 'Off (skipped)']]"
                unset="On"
                @update:model-value="set('enabled', $event)"
              />
            </FormField>
            <FormField label="If it fails" name="continue_on_error" :at="path" :problems="problems">
              <SegField
                :model-value="s.continue_on_error"
                unset="Stop the run"
                :options="[[true, 'Go on']]"
                @update:model-value="set('continue_on_error', $event)"
              />
            </FormField>
          </div>
          <template v-if="topLevel">
            <FormField
              label="Id"
              name="id"
              :at="path"
              :problems="problems"
              hint="For later steps' “after” and retry_from. Lowercase letters, digits, - and _."
            >
              <PlainField mono :model-value="s.id" @update:model-value="set('id', $event)" />
            </FormField>
            <FormField label="Runs" name="after" :at="path" :problems="problems">
              <SegField
                :model-value="afterMode"
                :options="[
                  ['order', 'In order'],
                  ['start', 'Beside, from the start'],
                  ['after', 'Beside, after…'],
                ]"
                @update:model-value="
                  set(
                    'after',
                    $event === 'order' ? undefined : $event === 'start' ? [] : earlierIds.slice(-1),
                  )
                "
              />
              <SegField
                v-if="afterMode === 'after'"
                class="mt-1.5"
                many
                :model-value="s.after"
                :options="earlierIds.map((id) => [id, id] as const)"
                @update:model-value="set('after', $event ?? [])"
              />
              <p v-if="afterMode === 'after' && !earlierIds.length" class="ed-hint">
                Give an earlier step an id first.
              </p>
            </FormField>
          </template>
        </div>
        <NotesField :model-value="s.notes" @update:model-value="set('notes', $event)" />
      </template>
    </template>
  </FormCard>
</template>
