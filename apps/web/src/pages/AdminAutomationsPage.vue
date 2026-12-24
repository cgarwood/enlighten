<script setup lang="ts">
/**
 * Automations, scripts, scenes and checklists are YAML files in the config folder; this page
 * lists what loaded with its live state, lets an admin run, stop, turn on and off, reset, opens the files in the
 * YAML editor, and shows the service lock, every problem the server found and past versions.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import type { ChecklistState, RunState } from '@enlighten/core';
import type { Issue } from '@enlighten/core/dashboard';
import {
  automationApi,
  editLink,
  LOCK_FILE,
  type AutomationFile,
  type AutomationVersion,
} from '../automation/api.ts';
import AppDialog from '../components/ui/AppDialog.vue';
import { api, type AutomationList, type AutomationSummary } from '../lib/api.ts';
import { dateTime } from '../lib/format.ts';
import { failureFor, live, sendCommand, subscribe } from '../lib/live.ts';

const router = useRouter();
const list = ref<AutomationList>();
const files = ref<AutomationFile[]>([]);
const history = ref<AutomationVersion[]>([]);
const error = ref<string>();

async function load() {
  try {
    const [items, found, versions] = await Promise.all([
      api.automations(),
      automationApi.files(),
      automationApi.history(),
    ]);
    list.value = items;
    files.value = found;
    history.value = versions;
    subscribe([list.value.lockEntityId, ...list.value.items.map((i) => i.entityId)]);
    error.value = undefined;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(load);
watch(() => live.dashboardsVersion, load);

// ---------- Files ----------

const draftOf = (file: string) => files.value.find((f) => f.file === file)?.draft;
const draftText = (draft: NonNullable<AutomationFile['draft']>) =>
  `Draft by ${draft.updatedBy}, ${dateTime(draft.updatedAt)}`;
/** Files nothing above comes from: new drafts, pieces for !include, and ones that don't load. */
const others = computed(() =>
  files.value.filter((f) => f.items.length === 0 && f.file !== LOCK_FILE),
);
const describeFile = (f: AutomationFile) =>
  f.hash === null
    ? 'New, not published'
    : /(^|\/)_/.test(f.file)
      ? 'A piece other files include'
      : 'Nothing loaded from it';
const canEdit = (file: string | undefined): file is string =>
  files.value.some((f) => f.file === file);

const creating = ref<{ kind: AutomationSummary['kind']; title: string; id: string }>();
const createError = ref<string>();
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
function startCreate(kind: AutomationSummary['kind']) {
  creating.value = { kind, title: '', id: '' };
  createError.value = undefined;
}
function create() {
  const { kind, title, id } = creating.value!;
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) {
    createError.value = 'Give it a name; the id uses lowercase letters, digits, - and _.';
    return;
  }
  const file = `${kind}s/${id}.yaml`;
  if (list.value?.items.some((i) => i.key === `${kind}.${id}`) || canEdit(file)) {
    createError.value = `There is already a ${kind} with that id.`;
    return;
  }
  const link = editLink(file);
  void router.push({ ...link, query: { ...link.query, title: title.trim() || id } });
}

const SECTIONS = [
  { kind: 'automation', title: 'Automations', empty: 'No automations in automations/.' },
  { kind: 'script', title: 'Scripts', empty: 'No scripts in scripts/.' },
  { kind: 'scene', title: 'Scenes', empty: 'No scenes in scenes/.' },
  { kind: 'checklist', title: 'Checklists', empty: 'No checklists in checklists/.' },
] as const;
const byKind = (kind: AutomationSummary['kind']) =>
  (list.value?.items ?? []).filter((i) => i.kind === kind);

const stateOf = (item: AutomationSummary) => live.entities.get(item.entityId)?.state;
const run = (item: AutomationSummary) => stateOf(item)?.run as RunState | undefined;
const checklist = (item: AutomationSummary) =>
  stateOf(item)?.checklist as ChecklistState | undefined;
function describeChecklist(state: ChecklistState | undefined): string {
  if (!state) return '';
  if (state.complete) return `Complete · all ${state.total} done`;
  const last = Math.max(0, ...state.items.map((i) => i.at ?? 0));
  return `${state.done} of ${state.total} done${last ? ` · last tick ${dateTime(last)}` : ''}`;
}
const enabled = (item: AutomationSummary) =>
  (stateOf(item)?.switch as { on: boolean } | undefined)?.on ?? false;

function command(entityId: string, capability: string, action: string, params = {}) {
  sendCommand({ entityId, capability, action, params } as never);
}

const lockOn = computed(() => {
  const id = list.value?.lockEntityId;
  return id ? (live.entities.get(id)?.state.switch as { on: boolean } | undefined)?.on : undefined;
});

const STATE_LABEL: Record<RunState['state'], string> = {
  idle: 'Not run yet',
  running: 'Running',
  done: 'Finished',
  failed: 'Failed',
  cancelled: 'Stopped',
};
function describeRun(state: RunState | undefined): string {
  if (!state) return '';
  const when = state.endedAt ?? state.startedAt;
  const at = when ? ` ${dateTime(when)}` : '';
  if (state.state === 'running') {
    const done = state.steps.filter((s) => !['waiting', 'doing', 'todo'].includes(s.status)).length;
    const todo = state.steps.find((s) => s.status === 'todo' && !s.optional);
    if (todo) return `Waiting for someone: ${todo.title}`;
    const retrying = state.steps.find((s) => s.status === 'doing' && s.retry);
    if (retrying?.retry) {
      return `Running · ${retrying.title}: retry ${retrying.retry.attempt} of ${retrying.retry.of}`;
    }
    return `Running · step ${Math.min(done + 1, state.steps.length)} of ${state.steps.length}`;
  }
  return `${STATE_LABEL[state.state]}${at}${state.message ? ` · ${state.message}` : ''}`;
}

/** When a retry happened, to the second. */
const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });

/** Which items show their steps. */
const opened = ref(new Set<string>());
function toggleSteps(key: string) {
  if (!opened.value.delete(key)) opened.value.add(key);
}
const STEP_MARK: Record<RunState['steps'][number]['status'], string> = {
  waiting: '·',
  doing: '…',
  todo: '☐',
  done: '✓',
  failed: '✕',
  skipped: '–',
};

/** The last command on an item that didn't work: starting, recalling or turning on and off. */
const failure = (entityId: string) =>
  (['run', 'trigger', 'switch', 'checklist'] as const)
    .map((capability) => failureFor(entityId, capability)?.message)
    .find(Boolean);

const issues = computed(() => list.value?.issues ?? []);
const errors = computed(() => issues.value.filter((i) => i.severity === 'error').length);
const where = (issue: Issue) =>
  issue.file ? `${issue.file}${issue.line ? `:${issue.line}` : ''}` : '';
</script>

<template>
  <main class="mx-auto w-full max-w-4xl space-y-8 p-6">
    <section>
      <h1 class="mb-1 text-xl font-semibold">Automations</h1>
      <p class="mb-4 text-sm text-ink-400">
        Edit them here, or as YAML files in the server's config folder (automations/, scripts/,
        scenes/, checklists/); changes to the files load when you save.
        <template v-if="list?.loadedAt"
          >Last loaded {{ new Date(list.loadedAt).toLocaleTimeString() }}. Times in automations are
          in the server's time zone, {{ list.timeZone }}.</template
        >
      </p>
      <p v-if="error" class="text-live">{{ error }}</p>

      <div
        v-if="list"
        class="flex items-center justify-between gap-4 rounded-xl border px-4 py-3"
        :class="lockOn ? 'border-live/60 bg-live/10' : 'border-ink-700 bg-ink-850'"
      >
        <div>
          <div class="font-semibold">Service lock {{ lockOn ? 'on' : 'off' }}</div>
          <div class="text-sm text-ink-400">
            While on, the panels in service-lock.yaml can't change anything but their emergency
            button. People who sign in are never locked.
          </div>
          <div v-if="failure(list.lockEntityId)" class="text-sm text-live" role="alert">
            {{ failure(list.lockEntityId) }}
          </div>
          <RouterLink :to="editLink(LOCK_FILE)" class="text-sm text-accent hover:underline">
            Edit its rules{{ draftOf(LOCK_FILE) ? ' (draft)' : '' }}
          </RouterLink>
        </div>
        <button
          type="button"
          class="shrink-0 rounded-lg border px-4 py-2 font-semibold"
          :class="lockOn ? 'border-live bg-live text-white' : 'border-ink-600 hover:border-ink-500'"
          @click="command(list.lockEntityId, 'switch', 'set', { on: !lockOn })"
        >
          {{ lockOn ? 'Unlock panels' : 'Lock panels' }}
        </button>
      </div>
    </section>

    <section v-for="section in SECTIONS" :key="section.kind">
      <div class="mb-3 flex items-center justify-between">
        <h2 class="text-lg font-semibold">{{ section.title }}</h2>
        <button
          type="button"
          class="rounded-lg border border-ink-700 px-3 py-1.5 text-sm hover:border-ink-600"
          @click="startCreate(section.kind)"
        >
          New {{ section.kind }}
        </button>
      </div>
      <p v-if="list && byKind(section.kind).length === 0" class="text-sm text-ink-400">
        {{ section.empty }}
      </p>
      <ul class="space-y-2">
        <li
          v-for="item in byKind(section.kind)"
          :key="item.key"
          class="flex items-center gap-4 rounded-xl border border-ink-700 bg-ink-850 px-4 py-3"
        >
          <div class="min-w-0 flex-1">
            <div class="flex items-baseline gap-2">
              <span class="font-semibold">{{ item.name }}</span>
              <span class="font-mono text-xs text-ink-400">{{ item.key }}</span>
            </div>
            <div v-if="item.description" class="text-sm text-ink-300">{{ item.description }}</div>
            <div
              v-if="item.kind === 'checklist'"
              class="text-sm"
              :class="checklist(item)?.complete ? 'text-accent' : 'text-ink-400'"
            >
              {{ describeChecklist(checklist(item)) }}
            </div>
            <div
              v-else-if="item.kind !== 'scene'"
              class="text-sm"
              :class="{
                'text-live': run(item)?.state === 'failed',
                'text-accent': run(item)?.state === 'running',
                'text-ink-400': !['failed', 'running'].includes(run(item)?.state ?? ''),
              }"
            >
              {{ describeRun(run(item)) }}
            </div>
            <div v-if="draftOf(item.file)" class="text-sm text-pending">
              {{ draftText(draftOf(item.file)!) }}
            </div>
            <div v-if="run(item)?.skipped" class="text-sm text-ink-300">
              Triggered {{ dateTime(run(item)!.skipped!.at) }} ({{ run(item)!.skipped!.trigger }})
              but didn’t run: {{ run(item)!.skipped!.why }}
            </div>
            <div v-if="failure(item.entityId)" class="text-sm text-live" role="alert">
              {{ failure(item.entityId) }}
            </div>
            <button
              v-if="run(item)?.startedAt"
              type="button"
              class="mt-1 text-sm text-ink-300 hover:text-ink-100"
              :aria-expanded="opened.has(item.key)"
              @click="toggleSteps(item.key)"
            >
              {{ opened.has(item.key) ? '▾ Hide steps' : '▸ Steps' }}
            </button>
            <div v-if="opened.has(item.key) && run(item)?.startedAt" class="mt-1 text-sm">
              <div class="text-ink-400">
                {{ dateTime(run(item)!.startedAt!) }}
                <template v-if="run(item)!.reason">· {{ run(item)!.reason }}</template>
              </div>
              <ol class="mt-1 space-y-0.5">
                <li
                  v-for="(step, i) in run(item)!.steps"
                  :key="i"
                  class="flex gap-2"
                  :class="{
                    'text-live': step.status === 'failed',
                    'text-accent': step.status === 'doing',
                    'text-ink-400': step.status === 'waiting' || step.status === 'skipped',
                  }"
                >
                  <span class="w-4 shrink-0 text-center" :title="step.status">{{
                    STEP_MARK[step.status]
                  }}</span>
                  <span
                    >{{ step.title }}<template v-if="step.message">: {{ step.message }}</template
                    ><template v-if="step.retry && step.status === 'doing'">
                      · retry {{ step.retry.attempt }} of {{ step.retry.of }}</template
                    >
                    <ul v-if="step.attempts?.length" class="text-ink-400">
                      <li v-for="(attempt, j) in step.attempts" :key="j">
                        {{ clock(attempt.at) }} · {{ attempt.message }}
                      </li>
                    </ul>
                  </span>
                </li>
              </ol>
            </div>
          </div>
          <label v-if="item.kind === 'automation'" class="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              :checked="enabled(item)"
              @change="command(item.entityId, 'switch', 'set', { on: !enabled(item) })"
            />
            On
          </label>
          <RouterLink
            :to="editLink(item.file)"
            class="rounded-lg border border-ink-600 px-3 py-1.5 hover:border-ink-500"
          >
            Edit
          </RouterLink>
          <button
            v-if="item.kind === 'checklist'"
            type="button"
            class="rounded-lg border border-ink-600 px-3 py-1.5 hover:border-ink-500"
            :disabled="!checklist(item)?.items.some((i) => i.done)"
            @click="command(item.entityId, 'checklist', 'reset')"
          >
            Reset
          </button>
          <template v-else-if="item.kind === 'scene'">
            <button
              type="button"
              class="rounded-lg border border-ink-600 px-3 py-1.5 hover:border-ink-500"
              @click="command(item.entityId, 'trigger', 'fire')"
            >
              Recall
            </button>
          </template>
          <template v-else>
            <button
              v-if="run(item)?.state === 'running'"
              type="button"
              class="rounded-lg border border-live/60 px-3 py-1.5 text-live hover:border-live"
              @click="command(item.entityId, 'run', 'stop')"
            >
              Stop
            </button>
            <button
              v-else
              type="button"
              class="rounded-lg border border-ink-600 px-3 py-1.5 hover:border-ink-500"
              :title="item.kind === 'automation' ? 'Runs the actions now, skipping conditions' : ''"
              @click="command(item.entityId, 'run', 'start')"
            >
              Run
            </button>
          </template>
        </li>
      </ul>
    </section>

    <section v-if="others.length">
      <h2 class="mb-3 text-lg font-semibold">Other files</h2>
      <ul class="space-y-2">
        <li
          v-for="f in others"
          :key="f.file"
          class="flex items-center gap-4 rounded-xl border border-ink-700 bg-ink-850 px-4 py-3"
        >
          <div class="min-w-0 flex-1">
            <div class="font-mono text-sm">{{ f.file }}</div>
            <div class="text-sm" :class="f.draft ? 'text-pending' : 'text-ink-400'">
              {{ describeFile(f) }}{{ f.draft ? ` · ${draftText(f.draft)}` : '' }}
            </div>
          </div>
          <RouterLink
            :to="editLink(f.file)"
            class="rounded-lg border border-ink-600 px-3 py-1.5 hover:border-ink-500"
          >
            Edit
          </RouterLink>
        </li>
      </ul>
    </section>

    <section>
      <h2 class="mb-3 text-lg font-semibold">
        Problems
        <span class="text-sm font-normal text-ink-400">
          {{
            issues.length
              ? `${errors} error${errors === 1 ? '' : 's'}, ${issues.length - errors} warning${issues.length - errors === 1 ? '' : 's'}`
              : 'none'
          }}
        </span>
      </h2>
      <ul class="space-y-2">
        <li
          v-for="(issue, i) in issues"
          :key="i"
          class="rounded-lg border px-4 py-3"
          :class="
            issue.severity === 'error'
              ? 'border-live/50 bg-live/10'
              : 'border-pending/40 bg-pending/10'
          "
        >
          <RouterLink
            v-if="canEdit(issue.file)"
            :to="editLink(issue.file, { line: issue.line })"
            class="font-mono text-xs text-accent hover:underline"
          >
            {{ where(issue) }}
          </RouterLink>
          <div v-else class="font-mono text-xs text-ink-300">{{ where(issue) }}</div>
          <div class="whitespace-pre-line">{{ issue.message }}</div>
        </li>
      </ul>
    </section>

    <section>
      <h2 class="mb-1 text-lg font-semibold">History</h2>
      <p class="mb-3 text-sm text-ink-400">
        Each publish from here keeps the version it replaced. Opening one puts it in the editor;
        nothing changes until you publish it.
      </p>
      <p v-if="!history.length" class="text-sm text-ink-400">Nothing published from here yet.</p>
      <ul class="space-y-1.5">
        <li
          v-for="h in history.slice(0, 20)"
          :key="h.id"
          class="rounded-lg border border-ink-700 px-4 py-2 text-sm"
        >
          <div
            v-for="(existed, file) in h.files"
            :key="file"
            class="flex items-center justify-between gap-3"
          >
            <div class="min-w-0">
              {{ dateTime(h.at) }} · {{ h.by }}
              <div class="truncate font-mono text-xs text-ink-400">{{ file }}</div>
            </div>
            <RouterLink
              v-if="existed"
              :to="editLink(String(file), { version: h.id })"
              class="shrink-0 rounded-lg border border-ink-700 px-3 py-1 hover:border-ink-600"
            >
              Open the version before
            </RouterLink>
            <span v-else class="shrink-0 text-ink-400">Created</span>
          </div>
        </li>
      </ul>
    </section>

    <AppDialog
      v-if="creating"
      :open="true"
      :title="`New ${creating.kind}`"
      @update:open="(o) => !o && (creating = undefined)"
    >
      <form class="space-y-3" @submit.prevent="create">
        <label class="block">
          <span class="mb-1 block text-sm text-ink-300">Name</span>
          <input
            v-model="creating.title"
            class="w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2"
            @input="creating.id = slug(creating.title)"
          />
        </label>
        <label class="block">
          <span class="mb-1 block text-sm text-ink-300"
            >Id (dashboards call it {{ creating.kind }}.{{ creating.id || '…' }})</span
          >
          <input
            v-model="creating.id"
            class="w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 font-mono"
          />
        </label>
        <p v-if="createError" class="text-sm text-live">{{ createError }}</p>
        <div class="flex justify-end gap-2">
          <button
            type="button"
            class="rounded-lg border border-ink-700 px-3 py-1.5"
            @click="creating = undefined"
          >
            Cancel
          </button>
          <button type="submit" class="rounded-lg bg-accent px-3 py-1.5 font-semibold text-ink-950">
            Create
          </button>
        </div>
      </form>
    </AppDialog>
  </main>
</template>
