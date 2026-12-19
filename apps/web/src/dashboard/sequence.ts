/**
 * Runs a preset's steps one after another for the progress screen: each step's actions, then
 * a wait for its `until` condition or, without one, for its commands to be confirmed. A step
 * that times out or whose command fails is marked failed and the next one starts anyway, so
 * one projector that won't wake doesn't stop the rest of the room.
 *
 * It runs in the panel while the dashboard is open, so leaving the progress screen (or the
 * standby screen) doesn't stop it; closing the dashboard does.
 */
import { reactive, ref, watch } from 'vue';
import { durationMs, evaluateBoolean, type WidgetScope } from '@enlighten/core/dashboard';
import { failureFor, pendingFor } from '../lib/live.ts';
import type { DashboardRuntime, SentCommand, SequenceRequest } from './runtime.ts';

export type StepStatus = 'waiting' | 'doing' | 'done' | 'failed';

export interface Sequence {
  title: string;
  note: string | undefined;
  openLabel: string;
  page: string | undefined;
  /** The preset's accent colour, for the progress screen. */
  color: string | undefined;
  steps: { title: string; status: StepStatus }[];
  state: 'running' | 'done' | 'failed' | 'cancelled';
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
    if (sent.some((c) => failureFor(c.entityId, c.capability))) return 'failed';
    return sent.every((c) => !pendingFor(c.entityId, c.capability)) ? 'ok' : undefined;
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

  function cancel() {
    if (current.value?.state === 'running') current.value.state = 'cancelled';
    visible.value = false;
  }

  /** Leave the progress screen for the preset's page; the steps keep running. */
  function open() {
    visible.value = false;
    const page = current.value?.page;
    if (page) runtime.navigate(page);
  }

  return { current, visible, start, cancel, open, show: () => (visible.value = true) };
}

export type Sequencer = ReturnType<typeof useSequencer>;
