/**
 * A preset's progress screen, for one of two kinds of preset:
 *
 * - **A script on the server** (`entity: script.room_on`): the server runs it, and this follows
 *   the script's `run` state. It keeps going whatever happens to the panel.
 * - **Steps in the dashboard**: runs them here one after another: each step's actions, then a
 *   wait for its `until` condition or, without one, for its commands to be confirmed. It runs
 *   while the dashboard is open, so leaving the progress screen (or the standby screen)
 *   doesn't stop it; closing the dashboard does.
 *
 * Either way, a step that times out or fails is marked failed and the next one starts anyway,
 * so one projector that won't wake doesn't stop the rest of the room.
 */
import { reactive, ref, watch } from 'vue';
import type { EntityId, RunState, RunStepStatus } from '@enlighten/core';
import { durationMs, evaluateBoolean, type WidgetScope } from '@enlighten/core/dashboard';
import { failureFor, live, sendCommand, serverNow } from '../lib/live.ts';
import { commandFailure, commandPending, type SentCommand } from './feedback.ts';
import {
  hasManualSteps,
  type DashboardRuntime,
  type FollowRequest,
  type SequenceRequest,
} from './runtime.ts';

/** One line of the progress screen; the rest of the keys come from a script (see `RunState`). */
export type SequenceStep = Omit<RunState['steps'][number], 'status'> & {
  status: Exclude<RunStepStatus, 'skipped'>;
};

export interface Sequence {
  title: string;
  note: string | undefined;
  openLabel: string;
  page: string | undefined;
  /** The preset's accent colour, for the progress screen. */
  color: string | undefined;
  steps: SequenceStep[];
  /** Some steps are for a person to do and tick off. */
  manual?: boolean | undefined;
  /** Which run of the script this is. */
  startedAt?: number | undefined;
  state: 'running' | 'done' | 'failed' | 'cancelled';
  /** Why it failed, when the server says. */
  message?: string | undefined;
  /** The script being followed, which Cancel stops. */
  entityId?: EntityId | undefined;
}

const DEFAULT_TIMEOUT_MS = 30_000;
/** Each step shows as in progress at least this long, so the list reads as it goes. */
const MIN_STEP_MS = 600;
/** After the last step, how long the finished list stays before the page opens. */
const FINISHED_PAUSE_MS = 1_200;

/** Resolve with the first defined value `test` gives, or undefined after `ms`. */
function waitFor<T>(test: () => T | undefined, ms: number): Promise<T | undefined> {
  const first = test();
  if (first !== undefined) return Promise.resolve(first);
  return new Promise((resolve) => {
    const stop = watch(test, (value) => {
      if (value === undefined) return;
      window.clearTimeout(timer);
      stop();
      resolve(value);
    });
    const timer = window.setTimeout(() => {
      stop();
      resolve(undefined);
    }, ms);
  });
}

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

export function useSequencer(
  runtime: Pick<DashboardRuntime, 'run' | 'navigate'>,
  scope: WidgetScope,
) {
  const current = ref<Sequence>();
  /** The progress screen is showing. */
  const visible = ref(false);
  let run = 0;

  function settled(sent: SentCommand[]): 'ok' | 'failed' | undefined {
    if (sent.some((c) => commandFailure(c) !== undefined)) return 'failed';
    return !sent.some(commandPending) ? 'ok' : undefined;
  }

  async function start(request: SequenceRequest) {
    const id = ++run;
    const sequence = reactive<Sequence>({
      title: request.title,
      note: request.note,
      openLabel: request.openLabel ?? 'Open dashboard',
      page: request.page,
      color: request.color,
      steps: request.steps.map((step) => ({ title: step.title, status: 'waiting' })),
      state: 'running',
    });
    current.value = sequence;
    visible.value = true;
    const live = () => run === id && sequence.state === 'running';

    for (const [index, step] of request.steps.entries()) {
      if (!live()) return;
      const shown = sequence.steps[index]!;
      shown.status = 'doing';
      const began = performance.now();
      const sent = step.do ? runtime.run(step.do) : [];
      const timeout = durationMs(step.timeout) ?? DEFAULT_TIMEOUT_MS;
      const result =
        step.until !== undefined
          ? await waitFor(
              () => (evaluateBoolean(step.until, scope) ? ('ok' as const) : undefined),
              timeout,
            )
          : await waitFor(() => settled(sent), timeout);
      const left = MIN_STEP_MS - (performance.now() - began);
      if (left > 0) await sleep(left);
      if (!live()) return;
      shown.status = result === 'ok' ? 'done' : 'failed';
    }

    sequence.state = sequence.steps.some((s) => s.status === 'failed') ? 'failed' : 'done';
    if (sequence.state !== 'done') return;
    await sleep(FINISHED_PAUSE_MS);
    // Open the page only if the operator is still watching this sequence.
    if (run === id && visible.value) open();
  }

  /** Start a script on the server and follow its progress. */
  function follow(request: FollowRequest) {
    const id = ++run;
    const sequence = reactive<Sequence>({
      title: request.title,
      note: request.note,
      openLabel: request.openLabel ?? (request.page ? 'Open dashboard' : 'Hide'),
      page: request.page,
      color: request.color,
      steps: [],
      state: 'running',
      entityId: request.entityId,
    });
    current.value = sequence;
    visible.value = true;
    // A run that started after this (with some slack for clocks) is the one asked for.
    const after = serverNow() - 2_000;
    let ours = request.join === true;
    let begun = false;
    const runState = () => live.entities.get(request.entityId)?.state.run as RunState | undefined;
    if (!request.join) {
      sendCommand({ entityId: request.entityId, capability: 'run', action: 'start', params: {} });
    }

    // `immediate` can finish before `watch` returns, so stopping is deferred until it has.
    const watching: { stop?: () => void } = {};
    let finished = false;
    const stop = () => {
      finished = true;
      watching.stop?.();
    };
    watching.stop = watch(
      () => [runState(), failureFor(request.entityId, 'run')] as const,
      ([state, failure]) => {
        if (run !== id) return stop();
        if (!state) return;
        // Already running (e.g. started from another panel): follow that run.
        if (state.state === 'running' || (state.startedAt ?? 0) >= after) ours = true;
        sequence.steps = state.steps.map((step) => ({
          ...step,
          status: !ours ? 'waiting' : step.status === 'skipped' ? 'done' : step.status,
        }));
        sequence.manual = hasManualSteps(state);
        sequence.startedAt = state.startedAt;
        if (!ours) {
          if (failure) {
            sequence.state = 'failed';
            sequence.message = failure.message;
            stop();
          }
          return;
        }
        if (state.state === 'idle') {
          // It was running, and the server knows nothing of it: it restarted.
          if (sequence.startedAt === undefined && begun) {
            sequence.state = 'failed';
            sequence.message = 'Enlighten restarted. Start it again.';
          }
          return;
        }
        begun = true;
        sequence.state = state.state;
        sequence.message = state.message;
        if (state.state === 'running') return;
        // Optional steps can still be ticked off, so keep the list up, and up to date.
        if (sequence.manual) return;
        stop();
        if (state.state === 'done') {
          void sleep(FINISHED_PAUSE_MS).then(() => {
            if (run === id && visible.value) open();
          });
        }
      },
      { immediate: true, deep: true },
    );
    if (finished) watching.stop();
  }

  /** Tick off a step someone has done. */
  function confirm(step: number) {
    const { entityId, startedAt } = current.value ?? {};
    if (!entityId || startedAt === undefined) return;
    sendCommand({ entityId, capability: 'run', action: 'confirm', params: { step, startedAt } });
  }

  function cancel() {
    const sequence = current.value;
    if (sequence?.state === 'running') {
      // A script keeps running on the server unless it is told to stop.
      if (sequence.entityId) {
        sendCommand({ entityId: sequence.entityId, capability: 'run', action: 'stop', params: {} });
      }
      sequence.state = 'cancelled';
    }
    visible.value = false;
  }

  /** Leave the progress screen for the preset's page; the steps keep running. */
  function open() {
    visible.value = false;
    const page = current.value?.page;
    if (page) runtime.navigate(page);
  }

  return {
    current,
    visible,
    start,
    follow,
    confirm,
    cancel,
    open,
    show: () => (visible.value = true),
  };
}

export type Sequencer = ReturnType<typeof useSequencer>;
