/**
 * One script or automation's runs: starting them under its run mode, cancelling them, and
 * publishing the progress of the latest one as its `run` state.
 */
import type { CommandOrigin, CommandResult, RunState, RunStepStatus } from '@enlighten/core';
import type { Action, RunMode } from '@enlighten/core/automation';
import { originLabel } from '../commands/router.ts';
import { withVars, type EngineContext } from './context.ts';
import { describeAction, RunCancelled, RunStopped, runSteps } from './runner.ts';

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
  done: Promise<void>;
}

const busy = (message: string): CommandResult => ({
  ok: false,
  error: { code: 'busy', message },
});

export class Routine {
  readonly key: string;
  readonly #options: RoutineOptions;
  readonly #titles: string[];
  readonly #runs = new Set<Run>();
  readonly #queue: { origin: CommandOrigin; reason: string; vars: Vars | undefined }[] = [];
  /** The run whose progress is published. */
  #shown: Run | undefined;
  #state: RunState;

  constructor(options: RoutineOptions, previous?: RunState) {
    this.key = options.key;
    this.#options = options;
    this.#titles = options.actions.map(describeAction);
    // A reloaded routine keeps showing how its last run ended.
    this.#state =
      previous?.state === 'running' || !previous
        ? { state: 'idle', steps: this.#titles.map((title) => ({ title, status: 'waiting' })) }
        : previous;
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

  /** Cancel every run and anything queued. */
  stop(): void {
    this.#queue.length = 0;
    this.#cancelRuns();
  }

  /** Resolves when nothing is running or queued (for tests and shutdown). */
  async idle(): Promise<void> {
    while (this.#runs.size > 0) await Promise.all([...this.#runs].map((r) => r.done));
  }

  #cancelRuns(): void {
    for (const run of this.#runs) run.controller.abort();
  }

  #publish(state: RunState): void {
    this.#state = state;
    this.#options.publish(state);
  }

  #launch(origin: CommandOrigin, reason: string, vars: Vars | undefined): void {
    const { key, name, actions } = this.#options;
    const ctx = withVars(this.#options.ctx, vars);
    const controller = new AbortController();
    const steps: { title: string; status: RunStepStatus }[] = this.#titles.map((title) => ({
      title,
      status: 'waiting',
    }));
    const startedAt = Date.now();
    const run: Run = { controller, done: Promise.resolve() };
    this.#runs.add(run);
    this.#shown = run;
    const show = (state: Omit<RunState, 'steps' | 'startedAt'>) => {
      if (this.#shown === run)
        this.#publish({ ...state, startedAt, steps: steps.map((s) => ({ ...s })) });
    };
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
          (index, status) => {
            steps[index]!.status = status;
            show({ state: 'running' });
          },
        );
        if (failed > 0) {
          state = 'failed';
          message = `${failed} step${failed === 1 ? '' : 's'} didn't finish`;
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
          message = error instanceof Error ? error.message : String(error);
          ctx.log.error(`${name}: ${message}`);
        }
      }
      this.#runs.delete(run);
      show({ state, ...(message ? { message } : {}), endedAt: Date.now() });
      const level = state === 'failed' ? 'warn' : 'info';
      ctx.log[level](`${name}: ${state}${message ? ` (${message})` : ''}`);
      const next = this.#queue.shift();
      if (next) this.#launch(next.origin, next.reason, next.vars);
    })();
  }
}
