<script setup lang="ts">
/**
 * Edits one automation, script or scene file (or the service lock's rules) as YAML, and
 * automations and scripts also with forms. Both edit the same draft: the forms write the whole
 * file in the editor's style, with comments as `notes:`. What is typed is kept on the server as a
 * draft and checked as you go; nothing changes in the room until it is published. `?file=` names
 * the file, `line` a line to go to, `version` an old version to start from, and `title` makes a
 * new file.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import type { DeviceUse } from '@enlighten/core';
import type { Issue } from '@enlighten/core/dashboard';
import AppDialog from '../components/ui/AppDialog.vue';
import ModuleActionField from '../editor/fields/ModuleActionField.vue';
import '../editor/editor.css';
import { dateTime } from '../lib/format.ts';
import { editorApi, type EntityInfo } from '../editor/api.ts';
import {
  automationApi,
  LOCK_FILE,
  template,
  type FormFile,
  type OpenFile,
  type RefInfo,
} from './api.ts';
import AutomationForm from './form/AutomationForm.vue';
import { provideForm } from './form/context.ts';
import './form/form.css';
import { cardOf, localProblems, placeProblems, routineKind, type Problem } from './form/model.ts';
import { moduleStep } from './moduleSteps.ts';
import YamlEditor from './YamlEditor.vue';

const route = useRoute();
const router = useRouter();
const param = (name: string) => {
  const value = route.query[name];
  return typeof value === 'string' && value ? value : undefined;
};
const file = param('file') ?? '';

const editor = ref<InstanceType<typeof YamlEditor>>();
const kind = routineKind(file);
const opened = ref<OpenFile>();
const refs = ref<RefInfo[]>([]);
const issues = ref<Issue[]>([]);
const text = ref('');
/** The file's hash when these changes began. */
const base = ref<string | null>(null);
const error = ref<string>();
const notice = ref<string>();
const busy = ref(false);

const published = computed(() => opened.value?.text ?? null);
const changed = computed(() => opened.value !== undefined && text.value !== published.value);
const conflict = computed(
  () => opened.value !== undefined && changed.value && base.value !== opened.value.hash,
);
const errors = computed(() => issues.value.filter((i) => i.severity === 'error').length);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function show(next: string) {
  text.value = next;
  editor.value?.setText(next);
}

// ---------- Saving and checking ----------

const save = ref<'saved' | 'waiting' | 'failed'>('saved');
let timer: ReturnType<typeof setTimeout> | undefined;
let queue = Promise.resolve();

/** Keep the draft and check it. One at a time, so the last thing typed is what stays. */
function saveNow(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  queue = queue.then(async () => {
    const sent = text.value;
    try {
      await automationApi.saveDraft(file, base.value, sent);
      if (text.value === sent) save.value = 'saved';
      const result = await automationApi.check(file, sent);
      if (text.value === sent) issues.value = result.issues;
      error.value = undefined;
    } catch (e) {
      save.value = 'failed';
      error.value = message(e);
    }
  });
  return queue;
}
function typed(next: string) {
  // The first change starts from the file as it is now.
  if (!changed.value) base.value = opened.value?.hash ?? null;
  text.value = next;
  notice.value = undefined;
  save.value = 'waiting';
  clearTimeout(timer);
  timer = setTimeout(saveNow, 500);
}
async function flush() {
  await flushForm();
  return save.value === 'saved' ? queue : saveNow();
}

onBeforeRouteLeave(async () => {
  await flush();
  return save.value !== 'failed' || confirm("Your last changes aren't saved. Leave anyway?");
});
const warnUnsaved = (event: BeforeUnloadEvent) => {
  if (save.value !== 'saved') event.preventDefault();
};
window.addEventListener('beforeunload', warnUnsaved);
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', warnUnsaved);
  clearTimeout(timer);
  clearTimeout(formTimer);
});

// ---------- Opening ----------

async function open() {
  const next = await automationApi.open(file);
  opened.value = next;
  base.value = next.draft ? next.draft.base : next.hash;
  await nextTick();
  show(next.draft?.text ?? next.text ?? '');
}

async function openVersion(id: string) {
  versions.value = false;
  try {
    const old = await automationApi.oldText(id, file);
    typed(old.text);
    editor.value?.setText(old.text);
    await refreshForm();
    const at = opened.value?.history.find((h) => h.id === id)?.at;
    if (changed.value) {
      notice.value = `This is the version from before ${at ? dateTime(at) : 'that change'}. Publish to bring it back.`;
    }
  } catch (e) {
    error.value = message(e);
  }
}

onMounted(async () => {
  try {
    const [, found] = await Promise.all([open(), automationApi.refs()]);
    refs.value = found;
    if (kind) {
      void editorApi.entities().then(
        (list) => (entities.value = list),
        () => {},
      );
      void editorApi.workspace().then(
        (w) => {
          helpTopics.value = w.help.map(({ id, title }) => ({ id, title }));
          names.value = { aliases: w.context.aliases, devices: w.context.devices };
        },
        () => {},
      );
    }
    const { version, line, title } = {
      version: param('version'),
      line: param('line'),
      title: param('title'),
    };
    if (version) await openVersion(version);
    else if (published.value === null && !opened.value?.draft) {
      const start = template(file, title ?? '');
      // Keep a new one at once; the lock's rules only once something is typed.
      if (title) typed(start);
      else text.value = start;
      editor.value?.setText(start);
    }
    // So that reloading the page doesn't do it again.
    if (version || title) await router.replace({ query: { file } });
    if (save.value === 'saved') {
      issues.value = (await automationApi.check(file, text.value)).issues;
    }
    if (line) mode.value = 'yaml';
    await refreshForm();
    if (line) editor.value?.goTo(Number(line));
  } catch (e) {
    error.value = message(e);
  }
});

// ---------- Adding what a Companion module does ----------

const modules = computed(() => {
  const seen = new Set<string>();
  // An alias comes before the entity's own name, and is the one to use.
  return refs.value.filter(
    (r) => r.capabilities.includes('module') && !seen.has(r.id) && seen.add(r.id),
  );
});
const hasSteps = /^(automations|scripts)\//.test(file);
const adding = ref<{ ref: string; params: InstanceType<typeof ModuleActionField>['modelValue'] }>();
const addError = ref<string>();
function startAdding() {
  addError.value = undefined;
  adding.value = { ref: modules.value[0]!.ref, params: {} };
}
function addStep() {
  const { ref: name, params } = adding.value!;
  if (editor.value?.addStep(moduleStep(name, params))) adding.value = undefined;
  else addError.value = 'This file has no “actions:” or “sequence:” list to add it to.';
}

// ---------- Forms ----------

const MODE_KEY = 'enlighten.automation-editor.mode';
const mode = ref<'form' | 'yaml'>(
  kind && localStorage.getItem(MODE_KEY) !== 'yaml' ? 'form' : 'yaml',
);
const formFile = ref<FormFile>();
const formError = ref<string>();
/** The form has rewritten the text since it was read, so comments are notes now. */
const rewritten = ref(false);
const entities = ref<EntityInfo[]>([]);
const helpTopics = ref<{ id: string; title: string }[]>([]);
const names = ref<{ aliases: Record<string, string>; devices: Record<string, string> }>();
const readOnly = computed(() => formFile.value?.editable === false);

const problems = computed<Problem[]>(() => {
  if (!kind || !formFile.value) return [];
  return placeProblems(
    file,
    issues.value,
    formFile.value.lines,
    localProblems(kind, formFile.value.value),
  );
});
const unplaced = computed(() => problems.value.filter((p) => !p.path));
const problemCount = computed(() => {
  const errors = problems.value.filter((p) => p.severity === 'error').length;
  const warnings = problems.value.length - errors;
  const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
  return [errors && n(errors, 'error'), warnings && n(warnings, 'warning')]
    .filter(Boolean)
    .join(', ');
});
let shown = -1;
function nextProblem() {
  const placed = problems.value.filter((p) => p.path);
  if (!placed.length) return;
  shown = (shown + 1) % placed.length;
  void showProblem(placed[shown]!);
}
if (kind) {
  provideForm({
    file,
    kind,
    refs,
    entities,
    problems,
    listFile: computed(() => Array.isArray(formFile.value?.value)),
    helpTopics,
    names,
  });
}

/** Read the draft's text into the form; on a file the form can't take, stay with YAML. */
async function readForm(): Promise<boolean> {
  if (!kind) return false;
  try {
    formFile.value = await automationApi.formRead(file, text.value);
    formError.value = undefined;
    rewritten.value = false;
    return formFile.value.editable;
  } catch (e) {
    formFile.value = undefined;
    formError.value = message(e);
    return false;
  }
}

let formTimer: ReturnType<typeof setTimeout> | undefined;
let formQueue = Promise.resolve();
function formChanged(value: unknown) {
  if (!formFile.value) return;
  formFile.value = { ...formFile.value, value };
  notice.value = undefined;
  save.value = 'waiting';
  clearTimeout(formTimer);
  formTimer = setTimeout(writeForm, 300);
}
/** Write the form's value into the draft as text. */
function writeForm(): Promise<void> {
  clearTimeout(formTimer);
  formTimer = undefined;
  formQueue = formQueue.then(async () => {
    const sent = formFile.value?.value;
    if (sent === undefined) return;
    try {
      const out = await automationApi.formWrite(file, sent);
      if (formFile.value?.value !== sent) return;
      formFile.value = { ...formFile.value, lines: out.lines };
      rewritten.value = true;
      editor.value?.setText(out.text);
      if (out.text !== text.value) typed(out.text);
      else if (save.value === 'waiting') save.value = 'saved';
    } catch (e) {
      save.value = 'failed';
      error.value = message(e);
    }
  });
  return formQueue;
}
const flushForm = () => (formTimer ? writeForm() : formQueue);

async function setMode(next: 'form' | 'yaml') {
  if (next === mode.value) return;
  if (next === 'yaml') {
    await flushForm();
    mode.value = 'yaml';
  } else {
    await flush();
    if (!(await readForm())) return;
    mode.value = 'form';
  }
  localStorage.setItem(MODE_KEY, next);
}

/** After the text changed from outside the form (opening, discarding, an old version). */
async function refreshForm() {
  if (mode.value === 'form' && !(await readForm())) mode.value = 'yaml';
}

/** Unfold the cards down to a problem's, and bring it into view. */
async function showProblem(problem: Problem) {
  if (mode.value !== 'form' || !problem.path) return;
  const at = cardOf(problem.path, Array.isArray(formFile.value?.value));
  for (let n = 1; n <= at.length; n++) {
    const card = document.querySelector(`[data-path="${CSS.escape(at.slice(0, n).join('.'))}"]`);
    const fold = card?.querySelector(':scope > header .af-fold');
    if (fold?.getAttribute('aria-expanded') === 'false') (fold as HTMLElement).click();
    await nextTick();
  }
  document
    .querySelector(`[data-path="${CSS.escape(at.join('.'))}"]`)
    ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ---------- Publishing ----------

const versions = ref(false);
const discarding = ref(false);
const deleting = ref<{ uses: DeviceUse[] }>();
/** Why publishing wants a second yes. */
const asking = ref<{ reason: 'conflict' } | { reason: 'running'; names: string[] }>();
let agreed: { overwrite?: boolean; stop?: boolean } = {};
let removing = false;

function start(remove: boolean) {
  agreed = {};
  removing = remove;
  return publish();
}

async function publish() {
  busy.value = true;
  asking.value = undefined;
  deleting.value = undefined;
  try {
    if (!removing) await flush();
    if (save.value === 'failed') return;
    const result = await automationApi.publish({
      file,
      base: removing ? opened.value!.hash : base.value,
      text: removing ? null : text.value,
      ...agreed,
    });
    if (result.ok) {
      if (removing) {
        save.value = 'saved';
        await router.push('/admin/automations');
        return;
      }
      await open();
      await refreshForm();
      issues.value = (await automationApi.check(file, text.value)).issues;
      notice.value = 'Published. It is in use now.';
    } else if (result.reason === 'invalid') {
      issues.value = result.issues;
      error.value = removing
        ? "It can't be deleted: something else would stop working. See the problems below."
        : undefined;
    } else {
      asking.value = result;
    }
  } catch (e) {
    error.value = message(e);
  } finally {
    busy.value = false;
  }
}

function agree() {
  if (asking.value?.reason === 'conflict') agreed.overwrite = true;
  else agreed.stop = true;
  return publish();
}

async function discard() {
  discarding.value = false;
  clearTimeout(timer);
  clearTimeout(formTimer);
  await formQueue;
  try {
    await queue;
    await automationApi.discardDraft(file);
    save.value = 'saved';
    if (published.value === null) {
      await router.push('/admin/automations');
      return;
    }
    await open();
    await refreshForm();
    issues.value = (await automationApi.check(file, text.value)).issues;
    error.value = notice.value = undefined;
  } catch (e) {
    error.value = message(e);
  }
}

async function askDelete() {
  try {
    deleting.value = { uses: await automationApi.uses(file) };
  } catch (e) {
    error.value = message(e);
  }
}

const USE_LABEL: Record<DeviceUse['kind'], string> = {
  dashboard: 'Dashboard',
  automation: 'Automation',
  script: 'Script',
  scene: 'Scene',
  checklist: 'Checklist',
  'service-lock': '',
  device: 'Device',
};
const status = computed(() => {
  if (save.value === 'waiting') return 'Saving…';
  if (save.value === 'failed') return 'Not saved';
  if (!changed.value) return published.value === null ? 'New' : 'Published';
  return 'Draft saved';
});
const button =
  'rounded-lg border border-ink-700 px-3 py-1.5 text-sm hover:border-ink-600 disabled:opacity-40';
</script>

<template>
  <main class="flex h-[calc(100dvh-3.25rem)] flex-col gap-3 p-4">
    <div class="flex flex-wrap items-center gap-2">
      <RouterLink to="/admin/automations" :class="button">‹ Automations</RouterLink>
      <h1 class="ml-1 min-w-0 truncate font-mono text-sm font-semibold">{{ file }}</h1>
      <span class="text-sm" :class="save === 'failed' ? 'text-live' : 'text-ink-400'" role="status">
        {{ status }}
      </span>
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <div v-if="kind" class="ed-seg" role="group" aria-label="Edit as">
          <button
            type="button"
            class="!px-3 !py-1.5 !text-sm"
            :class="{ on: mode === 'form' }"
            :aria-pressed="mode === 'form'"
            @click="setMode('form')"
          >
            Form
          </button>
          <button
            type="button"
            class="!px-3 !py-1.5 !text-sm"
            :class="{ on: mode === 'yaml' }"
            :aria-pressed="mode === 'yaml'"
            @click="setMode('yaml')"
          >
            YAML
          </button>
        </div>
        <button
          v-if="hasSteps && modules.length && mode === 'yaml'"
          type="button"
          :class="button"
          @click="startAdding"
        >
          Add module action
        </button>
        <button
          type="button"
          :class="button"
          :disabled="!opened?.history.length"
          @click="versions = true"
        >
          Versions
        </button>
        <button
          v-if="opened?.hash && file !== LOCK_FILE"
          type="button"
          :class="[button, 'text-live']"
          :disabled="busy"
          @click="askDelete"
        >
          Delete
        </button>
        <button
          type="button"
          :class="button"
          :disabled="!changed || busy"
          @click="discarding = true"
        >
          Discard changes
        </button>
        <button
          type="button"
          class="rounded-lg bg-accent px-4 py-1.5 text-sm font-semibold text-ink-950 disabled:opacity-40"
          :disabled="!changed || busy || errors > 0"
          :title="errors ? 'Fix the errors below first' : ''"
          @click="start(false)"
        >
          Publish
        </button>
      </div>
    </div>

    <p v-if="error" class="text-sm text-live" role="alert">{{ error }}</p>
    <p v-if="notice" class="text-sm text-cue" role="status">{{ notice }}</p>
    <p v-if="conflict" class="text-sm text-pending">
      The file changed on the server after this draft was begun{{
        opened?.draft ? ` by ${opened.draft.updatedBy}` : ''
      }}. Discard the draft to see the new version, or publish to replace it.
    </p>
    <p v-else-if="opened?.draft && changed && !notice" class="text-sm text-ink-400">
      Draft by {{ opened.draft.updatedBy }}, {{ dateTime(opened.draft.updatedAt) }}. The room still
      uses the published version.
    </p>

    <p v-if="readOnly" class="text-sm text-ink-300">
      This file says <code>editor: false</code>, so it opens only as YAML: the form would rewrite it
      in its own style.
    </p>
    <p v-else-if="kind && formError" class="text-sm text-pending">
      The form can't open this text: {{ formError }}. Fix it here, then switch to Form.
    </p>
    <p
      v-if="
        mode === 'form' &&
        formFile &&
        !rewritten &&
        (formFile.migration.notes ||
          formFile.migration.dropped.length ||
          formFile.migration.expanded)
      "
      class="text-sm text-ink-400"
    >
      The first change made here rewrites the file in the editor's style{{
        formFile.migration.notes
          ? formFile.migration.notes === 1
            ? ': its comment becomes a note'
            : `: its ${formFile.migration.notes} comments become notes`
          : ''
      }}{{
        formFile.migration.dropped.length
          ? `, ${formFile.migration.dropped.length} with nowhere to go are dropped`
          : ''
      }}{{ formFile.migration.expanded ? ', anchors and aliases are written out' : '' }}.
    </p>

    <div
      v-if="mode === 'form' && formFile"
      class="min-h-40 flex-1 overflow-y-auto"
      aria-label="Form"
    >
      <ul v-if="unplaced.length" class="af-problems mx-auto mb-3 max-w-[920px]">
        <li v-for="(p, i) in unplaced" :key="i" :class="p.severity">
          <span v-if="p.file" class="font-mono text-xs">{{ p.file }}: </span>{{ p.message }}
        </li>
      </ul>
      <AutomationForm :value="formFile.value" @update="formChanged" />
    </div>

    <div
      v-show="mode === 'yaml' || !formFile"
      class="min-h-40 flex-1 overflow-hidden rounded-xl border border-ink-700"
    >
      <YamlEditor
        ref="editor"
        :label="`YAML of ${file}`"
        :issues="issues.filter((i) => i.file === file)"
        :refs="refs"
        @change="typed"
      />
    </div>

    <div
      v-if="mode === 'form' && formFile && problems.length"
      class="flex shrink-0 flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-sm"
      :class="
        problems.some((p) => p.severity === 'error')
          ? 'border-live/50 bg-live/10'
          : 'border-pending/40 bg-pending/10'
      "
      role="status"
    >
      <span>{{ problemCount }}, each shown where it is.</span>
      <button
        v-if="problems.some((p) => p.path)"
        type="button"
        :class="[button, 'ml-auto']"
        @click="nextProblem"
      >
        Show next
      </button>
    </div>
    <section
      v-else-if="issues.length && mode === 'yaml'"
      class="max-h-48 shrink-0 overflow-y-auto"
      aria-label="Problems"
    >
      <ul class="space-y-1">
        <li v-for="(issue, i) in issues" :key="i">
          <component
            :is="issue.file === file ? 'button' : 'div'"
            :type="issue.file === file ? 'button' : undefined"
            class="flex w-full gap-3 rounded-lg border px-3 py-2 text-left text-sm"
            :class="
              issue.severity === 'error'
                ? 'border-live/50 bg-live/10'
                : 'border-pending/40 bg-pending/10'
            "
            @click="issue.file === file && issue.line && editor?.goTo(issue.line)"
          >
            <span class="shrink-0 font-mono text-xs leading-5 text-ink-300">
              {{ issue.file === file ? (issue.line ? `line ${issue.line}` : '') : issue.file }}
            </span>
            <span class="whitespace-pre-line">{{ issue.message }}</span>
          </component>
        </li>
      </ul>
    </section>

    <AppDialog
      v-if="adding"
      :open="true"
      title="Add module action"
      description="Something a Companion module does. It is added after the step the cursor is in."
      @update:open="(o) => !o && (adding = undefined)"
    >
      <div class="space-y-3">
        <select
          class="ed-input"
          aria-label="Module"
          :value="adding.ref"
          @change="adding = { ref: ($event.target as HTMLSelectElement).value, params: {} }"
        >
          <option v-for="m in modules" :key="m.id" :value="m.ref">
            {{ m.ref }} · {{ m.name }}
          </option>
        </select>
        <ModuleActionField
          :entity-id="modules.find((m) => m.ref === adding!.ref)?.id"
          :model-value="adding.params"
          @update:model-value="adding = { ...adding!, params: $event }"
        />
        <p v-if="addError" class="text-sm text-live" role="alert">{{ addError }}</p>
        <div class="flex justify-end gap-2">
          <button type="button" :class="button" @click="adding = undefined">Cancel</button>
          <button
            type="button"
            class="rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-ink-950 disabled:opacity-40"
            :disabled="!adding.params.action"
            @click="addStep"
          >
            Add
          </button>
        </div>
      </div>
    </AppDialog>

    <AppDialog
      v-model:open="versions"
      title="Versions"
      description="Each publish keeps what it replaced. Opening one puts its text in the editor; nothing changes until you publish."
    >
      <ul class="space-y-2">
        <li
          v-for="h in opened?.history"
          :key="h.id"
          class="flex items-center justify-between gap-3 text-sm"
        >
          <span>Before {{ dateTime(h.at) }}, when {{ h.by }} published</span>
          <button v-if="h.files[file]" type="button" :class="button" @click="openVersion(h.id)">
            Open
          </button>
          <span v-else class="text-ink-400">didn’t exist</span>
        </li>
      </ul>
    </AppDialog>

    <AppDialog
      v-model:open="discarding"
      title="Discard changes?"
      :description="
        published === null
          ? 'This was never published; the draft is thrown away.'
          : 'The draft is thrown away and the editor shows the published version.'
      "
    >
      <div class="flex justify-end gap-2">
        <button type="button" :class="button" @click="discarding = false">Cancel</button>
        <button
          type="button"
          class="rounded-lg bg-live px-3 py-1.5 text-sm font-semibold text-white"
          @click="discard"
        >
          Discard
        </button>
      </div>
    </AppDialog>

    <AppDialog
      v-if="deleting"
      :open="true"
      :title="`Delete ${file}?`"
      description="What it defines stops at once. It can be brought back from the history on the Automations page."
      @update:open="(o) => !o && (deleting = undefined)"
    >
      <div v-if="deleting.uses.length" class="mb-4 text-sm">
        <p class="text-pending">These use it and will stop finding it:</p>
        <ul class="mt-1 list-disc pl-5">
          <li v-for="use in deleting.uses" :key="use.kind + use.name">
            {{ USE_LABEL[use.kind] }} {{ use.name }}
          </li>
        </ul>
      </div>
      <div class="flex justify-end gap-2">
        <button type="button" :class="button" @click="deleting = undefined">Cancel</button>
        <button
          type="button"
          class="rounded-lg bg-live px-3 py-1.5 text-sm font-semibold text-white"
          @click="start(true)"
        >
          Delete
        </button>
      </div>
    </AppDialog>

    <AppDialog
      v-if="asking"
      :open="true"
      :title="asking.reason === 'conflict' ? 'The file changed meanwhile' : 'It is running now'"
      :description="
        asking.reason === 'conflict'
          ? 'Someone changed it on the server after you began. Going on replaces their version, which stays in Versions.'
          : `Going on stops ${asking.names.join(', ')} partway through.`
      "
      @update:open="(o) => !o && (asking = undefined)"
    >
      <div class="flex justify-end gap-2">
        <button type="button" :class="button" @click="asking = undefined">Cancel</button>
        <button
          type="button"
          class="rounded-lg bg-live px-3 py-1.5 text-sm font-semibold text-white"
          @click="agree"
        >
          {{
            asking.reason === 'conflict'
              ? 'Replace it'
              : removing
                ? 'Stop and delete'
                : 'Stop and publish'
          }}
        </button>
      </div>
    </AppDialog>
  </main>
</template>
