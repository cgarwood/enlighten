/**
 * One script or automation's runs: starting them under its run mode, cancelling them, and
 * publishing the progress of the latest one as its `run` state.
 */
import type { CommandOrigin, CommandResult, RunState } from '@enlighten/core';
import type { Action, RunMode } from '@enlighten/core/automation';
import { originLabel } from '../commands/router.ts';
import { withVars, type EngineContext } from './context.ts';
import { describeStep, RunCancelled, RunStopped, runSteps, type OpenSteps } from './runner.ts';

export interface RoutineOptions {
  /** Its entity key, e.g. `script.room_on`; also the origin of its commands. */
  key: string;
  name: string;
  mode: RunMode;
  max: number;
  actions: Action[];
  ctx: EngineContext;
  publish: (state: RunState) => void;
}

/** Template variables for a run, e.g. `trigger`. */
type Vars = Record<string, unknown>;

interface Run {
  controller: AbortController;
  /** Manual steps waiting for someone. */
  open: OpenSteps;
  done: Promise<void>;
}

/** Triggers can come in bursts (a MIDI fader): report skipped ones at most this often. */
const SKIP_PUBLISH_MS = 1_000;
const MAX_TEXT = 1_000;
/** Retries kept in a step's history. */
const MAX_ATTEMPTS = 50;

const busy = (message: string): CommandResult => ({
  ok: false,
  error: { code: 'busy', message },
});

export class Routine {
  readonly key: string;
  readonly #options: RoutineOptions;
  readonly #steps: RunState['steps'];
  readonly #runs = new Set<Run>();
  readonly #queue: { origin: CommandOrigin; reason: string; vars: Vars | undefined }[] = [];
  /** The run whose progress is published. */
  #shown: Run | undefined;
  #state: RunState;
  #skipTimer: NodeJS.Timeout | undefined;

  constructor(options: RoutineOptions, previous?: RunState) {
    this.key = options.key;
    this.#options = options;
    this.#steps = options.actions.map((action) => describeStep(action, options.actions));
    // A reloaded routine keeps showing how its last run ended.
    this.#state =
      previous?.state === 'running' || !previous ? { state: 'idle', steps: this.#steps } : previous;
    options.publish(this.#state);
  }

  get state(): RunState {
    return this.#state;
  }

  get running(): boolean {
    return this.#runs.size > 0;
  }

  /** Start a run as the run mode allows. `reason` is for the log; `vars` for templates. */
  start(origin: CommandOrigin, reason: string, vars?: Vars): CommandResult {
    const { mode, max, name, ctx } = this.#options;
    if (this.#runs.size > 0) {
      switch (mode) {
        case 'single':
          ctx.log.info(`${name}: already running; not started again (${reason})`);
          return busy(`${name} is already running`);
        case 'restart':
          this.#cancelRuns();
          break;
        case 'queued':
          if (this.#runs.size + this.#queue.length >= max) {
            return busy(`${name} already has ${max} runs waiting`);
          }
          this.#queue.push({ origin, reason, vars });
          return { ok: true };
        case 'parallel':
          if (this.#runs.size >= max) return busy(`${name} is already running ${max} times`);
          break;
      }
    }
    this.#launch(origin, reason, vars);
    return { ok: true };
  }

  /** A trigger went off but didn't start a run: show why, until one does. */
  skip(trigger: string, why: string): void {
    const skipped = {
      at: Date.now(),
      trigger: trigger.slice(0, MAX_TEXT),
      why: why.slice(0, MAX_TEXT),
    };
    this.#state = { ...this.#state, skipped };
    if (this.#skipTimer) return;
    this.#options.publish(this.#state);
    this.#skipTimer = setTimeout(() => {
      this.#skipTimer = undefined;
      if (this.#state.skipped && this.#state.skipped !== skipped) {
        this.#options.publish(this.#state);
      }
    }, SKIP_PUBLISH_MS);
  }

  /** Stop for good: the routine was removed or replaced. */
  dispose(): void {
    clearTimeout(this.#skipTimer);
    this.stop();
  }

  /** Cancel every run and anything queued. */
  stop(): void {
    this.#queue.length = 0;
    this.#cancelRuns();
  }

  /** Someone ticked off a manual step of the run that began at `startedAt`. */
  confirm(step: number, startedAt: number, by: string | undefined): CommandResult {
    const gone: CommandResult = {
      ok: false,
      error: { code: 'invalid_params', message: 'That step isn’t open any more' },
    };
    const state = this.#state;
    const current = state.steps[step];
    if (state.startedAt !== startedAt || !current?.manual) return gone;
    // Two panels, or a second tap.
    if (current.status === 'done') return { ok: true };
    if (current.status !== 'todo') return gone;
    const who = by?.slice(0, 200);
    const tick = this.#shown?.open.get(step);
    if (tick) tick(who);
    // Ticked a moment ago, or seen to be done; the run is about to say so.
    else if (state.state === 'running') return { ok: true };
    else {
      // An optional step can still be ticked off after the run has ended.
      const steps = state.steps.map((s, i) =>
        i === step ? { ...s, status: 'done' as const, ...(who ? { by: who } : {}) } : s,
      );
      this.#publish({ ...state, steps });
    }
    this.#options.ctx.log.info(
      `${this.#options.name}: "${current.title}" ticked off${who ? ` by ${who}` : ''}`,
    );
    return { ok: true };
  }

  /** Resolves when nothing is running or queued (for tests and shutdown). */
  async idle(): Promise<void> {
    while (this.#runs.size > 0) await Promise.all([...this.#runs].map((r) => r.done));
  }

  #cancelRuns(): void {
    for (const run of this.#runs) run.controller.abort();
  }

  #why(origin: CommandOrigin, reason: string): string {
    // An automation's own trigger says it all; otherwise say who.
    const own = origin.kind === 'automation' && origin.automationId === this.key;
    const who =
      origin.kind === 'client' && origin.actor
        ? `${origin.actor.kind} "${origin.actor.name}"`
        : originLabel(origin);
    return (own ? reason : `Started by ${who}`).slice(0, MAX_TEXT);
  }

  #publish(state: RunState): void {
    this.#state = state;
    this.#options.publish(state);
  }

  #launch(origin: CommandOrigin, reason: string, vars: Vars | undefined): void {
    const { key, name, actions } = this.#options;
    const ctx = withVars(this.#options.ctx, vars);
    const controller = new AbortController();
    const steps: RunState['steps'] = this.#steps.map((step) => ({ ...step }));
    const startedAt = Date.now();
    const run: Run = { controller, open: new Map(), done: Promise.resolve() };
    this.#runs.add(run);
    this.#shown = run;
    const about = { startedAt, reason: this.#why(origin, reason) };
    const show = (state: Omit<RunState, 'steps' | 'startedAt' | 'reason' | 'skipped'>) => {
      if (this.#shown !== run) return;
      const { skipped } = this.#state;
      this.#publish({
        ...state,
        ...about,
        ...(skipped ? { skipped } : {}),
        steps: steps.map((s) => ({ ...s })),
      });
    };
    // A new run: what was skipped before it no longer matters.
    const { skipped: _, ...rest } = this.#state;
    this.#state = rest;
    show({ state: 'running' });
    ctx.log.info(`${name}: started by ${originLabel(origin)} (${reason})`);

    run.done = (async () => {
      let state: RunState['state'] = 'done';
      let message: string | undefined;
      try {
        const failed = await runSteps(
          {
            ctx,
            origin: { kind: 'automation', automationId: key },
            signal: controller.signal,
            name,
          },
          actions,
          (index, status, { message, by, retry } = {}) => {
            const step = steps[index]!;
            step.status = status;
            if (retry) {
              step.retry = retry;
              const attempt = { at: Date.now(), message: (message ?? '').slice(0, MAX_TEXT) };
              step.attempts = [...(step.attempts ?? []), attempt].slice(-MAX_ATTEMPTS);
            } else if (message) step.message = message.slice(0, MAX_TEXT);
            if (by) step.by = by;
            show({ state: 'running' });
          },
          run.open,
        );
        if (failed > 0) {
          state = 'failed';
          const step = steps.find((s) => s.status === 'failed');
          message =
            failed === 1 && step
              ? `${step.title}: ${step.message ?? "didn't finish"}`
              : `${failed} steps didn't finish`;
        }
      } catch (error) {
        if (error instanceof RunCancelled) {
          state = 'cancelled';
          message = 'Stopped';
        } else if (error instanceof RunStopped) {
          state = error.failed ? 'failed' : 'done';
          message = error.message;
        } else {
          state = 'failed';
          const why = error instanceof Error ? error.message : String(error);
          const step = steps.find((s) => s.message === why.slice(0, MAX_TEXT));
          // Untitled steps are named after their action, which the message starts with already.
          message = step && !why.startsWith(step.title) ? `${step.title}: ${why}` : why;
          ctx.log.error(`${name}: ${message}`);
        }
      }
      this.#runs.delete(run);
      show({
        state,
        ...(message ? { message: message.slice(0, MAX_TEXT) } : {}),
        endedAt: Date.now(),
      });
      const level = state === 'failed' ? 'warn' : 'info';
      ctx.log[level](`${name}: ${state}${message ? ` (${message})` : ''}`);
      const next = this.#queue.shift();
      if (next) this.#launch(next.origin, next.reason, next.vars);
    })();
  }
}
