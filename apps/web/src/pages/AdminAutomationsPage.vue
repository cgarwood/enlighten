<script setup lang="ts">
/**
 * Automations, scripts and scenes are written as YAML in the config folder; this page lists
 * what loaded with its live state, lets an admin run, stop, turn on and off, and shows the
 * service lock and every problem the server found, with the file and line.
 */
import { computed, onMounted, ref, watch } from 'vue';
import type { RunState } from '@enlighten/core';
import type { Issue } from '@enlighten/core/dashboard';
import { api, type AutomationList, type AutomationSummary } from '../lib/api.ts';
import { dateTime } from '../lib/format.ts';
import { failureFor, live, sendCommand, subscribe } from '../lib/live.ts';

const list = ref<AutomationList>();
const error = ref<string>();

async function load() {
  try {
    list.value = await api.automations();
    subscribe([list.value.lockEntityId, ...list.value.items.map((i) => i.entityId)]);
    error.value = undefined;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(load);
watch(() => live.dashboardsVersion, load);

const SECTIONS = [
  { kind: 'automation', title: 'Automations', empty: 'No automations in automations/.' },
  { kind: 'script', title: 'Scripts', empty: 'No scripts in scripts/.' },
  { kind: 'scene', title: 'Scenes', empty: 'No scenes in scenes/.' },
] as const;
const byKind = (kind: AutomationSummary['kind']) =>
  (list.value?.items ?? []).filter((i) => i.kind === kind);

const stateOf = (item: AutomationSummary) => live.entities.get(item.entityId)?.state;
const run = (item: AutomationSummary) => stateOf(item)?.run as RunState | undefined;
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
    const done = state.steps.filter((s) => s.status !== 'waiting' && s.status !== 'doing').length;
    return `Running · step ${Math.min(done + 1, state.steps.length)} of ${state.steps.length}`;
  }
  return `${STATE_LABEL[state.state]}${at}${state.message ? ` · ${state.message}` : ''}`;
}

/** Which items show their steps. */
const opened = ref(new Set<string>());
function toggleSteps(key: string) {
  if (!opened.value.delete(key)) opened.value.add(key);
}
const STEP_MARK: Record<RunState['steps'][number]['status'], string> = {
  waiting: '·',
  doing: '…',
  done: '✓',
  failed: '✕',
  skipped: '–',
};

/** The last command on an item that didn't work: starting, recalling or turning on and off. */
const failure = (entityId: string) =>
  (['run', 'trigger', 'switch'] as const)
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
        Edit the YAML in the server's config folder (automations/, scripts/, scenes/); changes load
        when you save.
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
      <h2 class="mb-3 text-lg font-semibold">{{ section.title }}</h2>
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
              v-if="item.kind !== 'scene'"
              class="text-sm"
              :class="{
                'text-live': run(item)?.state === 'failed',
                'text-accent': run(item)?.state === 'running',
                'text-ink-400': !['failed', 'running'].includes(run(item)?.state ?? ''),
              }"
            >
              {{ describeRun(run(item)) }}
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
                    >{{ step.title
                    }}<template v-if="step.message">: {{ step.message }}</template></span
                  >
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
          <template v-if="item.kind === 'scene'">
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
          <div class="font-mono text-xs text-ink-300">{{ where(issue) }}</div>
          <div class="whitespace-pre-line">{{ issue.message }}</div>
        </li>
      </ul>
    </section>
  </main>
</template>
