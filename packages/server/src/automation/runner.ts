/**
 * Runs a routine's actions: commands through the router, waits, branches and loops, as in a
 * Home Assistant script.
 *
 * A failing action stops the run unless it says `continue_on_error`. A wait that times out goes
 * on (marked failed) unless it says `continue_on_timeout: false` or `on_timeout: abort`. With
 * `on_timeout: retry` it first resends the steps before it and waits again (see `retry.ts` in
 * core). Either way the progress screen shows which steps didn't finish, so one projector that
 * won't wake is visible without stopping the rest of the room.
 */
import type { CommandOrigin, RunState, RunStepStatus } from '@enlighten/core';
import {
  actionKind,
  continuesOnTimeout,
  DEFAULT_RETRIES,
  durationToMs,
  isRetryWait,
  retryStart,
  type Action,
  type CallAction,
  type ChooseAction,
  type Condition,
  type IfAction,
  type ManualAction,
  type ParallelAction,
  type RepeatAction,
  type SceneAction,
  type SequenceAction,
  type StopAction,
  type WaitTemplateAction,
  type WaitTriggerAction,
} from '@enlighten/core/automation';
import { checkCondition, checkConditions } from './conditions.ts';
import { asList, renderTemplates, template, type EngineContext } from './context.ts';
import { armTrigger, type Disarm } from './triggers.ts';

/** The run ended early: by `stop`, a false inline condition, or a failure. */
export class RunStopped extends Error {
  readonly failed: boolean;
  constructor(message: string, failed: boolean) {
    super(message);
    this.failed = failed;
  }
}

/** The run was cancelled (stopped from a panel, restarted, or the routine was removed). */
export class RunCancelled extends Error {
  constructor() {
    super('Cancelled');
  }
}

/** One action failed. `proceed` is set when the action itself says to go on (a timed-out wait). */
export class ActionError extends Error {
  readonly proceed: boolean;
  constructor(message: string, proceed = false) {
    super(message);
    this.proceed = proceed;
  }
}

export interface RunEnv {
  ctx: EngineContext;
  origin: CommandOrigin;
  signal: AbortSignal;
  /** For log lines, e.g. "script.room_on". */
  name: string;
  /** A wait timed out and is about to resend the steps before it. */
  onRetry?: (retry: { attempt: number; of: number }, message: string) => void;
  /** A retrying wait ran out of retries, and the run goes on without it. */
  onGaveUp?: (message: string) => void;
}

const MAX_LOOP = 10_000;

function checkCancelled(env: RunEnv): void {
  if (env.signal.aborted) throw new RunCancelled();
}

function sleep(env: RunEnv, ms: number): Promise<void> {
  checkCancelled(env);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      env.signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RunCancelled());
    };
    env.signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Resolve true when `test` holds (now or after a state change), false after `timeoutMs`.
 * `arm` may add its own sources of "done", such as triggers.
 */
function waitFor(
  env: RunEnv,
  test: (() => boolean) | undefined,
  timeoutMs: number | undefined,
  arm?: (done: () => void) => Disarm[],
): Promise<boolean> {
  checkCancelled(env);
  if (test?.()) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const disarms: Disarm[] = [];
    let timer: NodeJS.Timeout | undefined;
    const finish = (outcome: boolean | Error) => {
      for (const disarm of disarms) disarm();
      clearTimeout(timer);
      env.signal.removeEventListener('abort', onAbort);
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    const onAbort = () => finish(new RunCancelled());
    env.signal.addEventListener('abort', onAbort, { once: true });
    if (test) {
      disarms.push(
        env.ctx.store.subscribe((event) => {
          if (event.type !== 'telemetry' && test()) finish(true);
        }),
      );
    }
    if (arm) disarms.push(...arm(() => finish(true)));
    if (timeoutMs !== undefined) timer = setTimeout(() => finish(false), timeoutMs);
  });
}

async function call(env: RunEnv, action: CallAction): Promise<void> {
  const [capability, name] = action.action.split('.') as [string, string];
  const params = renderTemplates(env.ctx, action.data ?? {});
  const failures: string[] = [];
  // Each entity once, by its id, with the reference to name it by in errors.
  const targets = new Map<string, string>();
  for (const ref of asList(action.target.entity)) {
    const entityId = env.ctx.resolve(ref);
    if (!entityId) failures.push(`no entity "${ref}"`);
    else if (!targets.has(entityId)) targets.set(entityId, ref);
  }
  // A room's entities that have the capability, as Home Assistant's `area_id` targets.
  for (const room of asList(action.target.room)) {
    const ids = env.ctx.roomEntities?.(room);
    if (!ids) {
      failures.push(`no room "${room}"`);
      continue;
    }
    for (const entityId of ids) {
      const capabilities = env.ctx.store.get(entityId)?.definition.capabilities ?? {};
      if (Object.hasOwn(capabilities, capability) && !targets.has(entityId)) {
        targets.set(entityId, env.ctx.store.get(entityId)?.definition.name ?? entityId);
      }
    }
  }
  await Promise.all(
    [...targets].map(async ([entityId, ref]) => {
      const result = await env.ctx.execute(
        { entityId, capability, action: name, params },
        env.origin,
      );
      if (!result.ok) failures.push(`${ref}: ${result.error.message}`);
    }),
  );
  if (failures.length > 0) throw new ActionError(`${action.action}: ${failures.join('; ')}`);
}

/** Wait once; false when it timed out. */
function waitOnce(env: RunEnv, action: WaitTemplateAction | WaitTriggerAction): Promise<boolean> {
  const timeoutMs = action.timeout === undefined ? undefined : durationToMs(action.timeout);
  return 'wait_template' in action
    ? waitFor(env, () => Boolean(template(env.ctx, action.wait_template)), timeoutMs)
    : waitFor(env, undefined, timeoutMs, (done) =>
        asList(action.wait_for_trigger).map((trigger) => armTrigger(env.ctx, trigger, done)),
      );
}

async function wait(env: RunEnv, action: WaitTemplateAction | WaitTriggerAction): Promise<void> {
  if (!(await waitOnce(env, action))) {
    throw new ActionError('Timed out waiting', continuesOnTimeout(action));
  }
}

/**
 * Run `list[index]`. A wait with `on_timeout: retry` that times out resends the steps before it
 * in `list` and waits again, until it has retried `retries` times.
 */
async function runStep(env: RunEnv, list: Action[], index: number, topLevel: boolean) {
  const action = list[index]!;
  if (!isRetryWait(action)) return runAction(env, action);
  checkCancelled(env);
  const of = action.retries ?? DEFAULT_RETRIES;
  const title = describeAction(action);
  for (let attempt = 1; ; attempt++) {
    if (await waitOnce(env, action)) return;
    if (attempt > of) {
      const message = `Timed out waiting, ${of === 1 ? 'also after 1 retry' : `also after ${of} retries`}`;
      const goOn = continuesOnTimeout(action);
      if (goOn) env.onGaveUp?.(message);
      throw new ActionError(message, goOn);
    }
    const from = retryStart(list, index, topLevel);
    // The server's checks catch this before a run; this is for config that skipped them.
    if (typeof from === 'string') throw new ActionError(from);
    const resent = list
      .slice(from, index)
      .filter((a) => a.enabled !== false)
      .map((a) => describeAction(a));
    const message = `${title} timed out; resending ${resent.map((t) => `"${t}"`).join(', ')}`;
    env.onRetry?.({ attempt, of }, message);
    env.ctx.log.warn(`${env.name}: ${message} (retry ${attempt} of ${of})`);
    await runRange(env, list, from, index, topLevel);
  }
}

function holds(env: RunEnv, conditions: Condition | Condition[] | undefined): boolean {
  return checkConditions(env.ctx, conditions);
}

/** Run one action. Throws {@link ActionError}, {@link RunStopped} or {@link RunCancelled}. */
export async function runAction(env: RunEnv, action: Action): Promise<void> {
  checkCancelled(env);
  switch (actionKind(action)) {
    case 'action':
      return call(env, action as CallAction);
    case 'delay':
      return sleep(
        env,
        durationToMs((action as { delay: Parameters<typeof durationToMs>[0] }).delay),
      );
    case 'wait_template':
    case 'wait_for_trigger':
      return wait(env, action as WaitTemplateAction | WaitTriggerAction);
    case 'condition':
      if (!checkCondition(env.ctx, action as Exclude<Condition, string>, new Date())) {
        throw new RunStopped('A condition was not met', false);
      }
      return;
    case 'if': {
      const a = action as IfAction;
      if (holds(env, a.if)) return runNested(env, a.then);
      if (a.else !== undefined) return runNested(env, a.else);
      return;
    }
    case 'choose': {
      const a = action as ChooseAction;
      const option = a.choose.find((o) => holds(env, o.conditions));
      if (option) return runNested(env, option.sequence);
      if (a.default !== undefined) return runNested(env, a.default);
      return;
    }
    case 'repeat': {
      const { repeat } = action as RepeatAction;
      if (repeat.count !== undefined) {
        for (let i = 0; i < repeat.count; i++) await runNested(env, repeat.sequence);
        return;
      }
      for (let i = 0; i < MAX_LOOP; i++) {
        if (repeat.while !== undefined && !holds(env, repeat.while)) return;
        await runNested(env, repeat.sequence);
        if (repeat.until !== undefined && holds(env, repeat.until)) return;
      }
      throw new ActionError(`Repeated ${MAX_LOOP} times; stopped`);
    }
    case 'parallel': {
      const results = await Promise.allSettled(
        (action as ParallelAction).parallel.map((branch) => runNested(env, branch)),
      );
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) throw failed.reason;
      return;
    }
    case 'sequence':
      return runNested(env, (action as SequenceAction).sequence);
    case 'scene': {
      const ref = (action as SceneAction).scene;
      const entityId = env.ctx.resolve(ref);
      if (!entityId) throw new ActionError(`No scene "${ref}"`);
      const result = await env.ctx.execute(
        { entityId, capability: 'trigger', action: 'fire', params: {} },
        env.origin,
      );
      if (!result.ok) throw new ActionError(`${ref}: ${result.error.message}`);
      return;
    }
    case 'stop': {
      const a = action as StopAction;
      throw new RunStopped(a.stop, a.error === true);
    }
    case 'manual':
      throw new ActionError('A manual step has to be a top-level step');
    default:
      throw new ActionError('Unknown action');
  }
}

/** Run nested actions; a failure stops them unless the failing action says to go on. */
function runNested(env: RunEnv, actions: Action | Action[]): Promise<void> {
  const list = asList(actions);
  return runRange(env, list, 0, list.length, false);
}

/** Run `list[from..to)` in order, as {@link runNested} does. */
async function runRange(
  env: RunEnv,
  list: Action[],
  from: number,
  to: number,
  topLevel: boolean,
): Promise<void> {
  for (let index = from; index < to; index++) {
    const action = list[index]!;
    if (action.enabled === false) continue;
    try {
      await runStep(env, list, index, topLevel);
    } catch (error) {
      if (!(error instanceof ActionError)) throw error;
      if (!error.proceed && !action.continue_on_error) throw error;
      env.ctx.log.warn(`${env.name}: ${error.message}; going on`);
    }
  }
}

/**
 * How a step's status changed: why it failed, or who ticked it off. With `retry`, a wait in it
 * timed out and is resending: `message` says what, for the step's history.
 */
export type OnStep = (
  index: number,
  status: RunStepStatus,
  detail?: { message?: string; by?: string; retry?: { attempt: number; of: number } },
) => void;

/** Manual steps that are open, by index; calling one ticks it off. */
export type OpenSteps = Map<number, (by?: string) => void>;

const noop = () => {};

/**
 * Run a routine's top-level steps, reporting each one's status. Returns how many steps failed
 * without stopping the run.
 *
 * Steps run in order, each after everything before it, except:
 *
 * - a step with `after` runs beside the others, once the steps it names are done;
 * - an optional manual step opens in its turn, but nothing waits for it.
 *
 * The first failure that stops the run stops every step in progress.
 */
export async function runSteps(
  outer: RunEnv,
  actions: Action[],
  onStep: OnStep,
  open: OpenSteps = new Map(),
): Promise<number> {
  let failed = 0;
  let ended: { error: unknown } | undefined;
  /** Every step the run waits for is done. */
  let complete = false;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (outer.signal.aborted) abort();
  outer.signal.addEventListener('abort', abort, { once: true });
  const env: RunEnv = { ...outer, signal: controller.signal };

  const end = (error: unknown): never => {
    ended ??= { error };
    abort();
    throw error;
  };

  /** Open a manual step, and wait until it is ticked off or its `until` holds. */
  const manual = async (index: number, action: ManualAction): Promise<void> => {
    onStep(index, 'todo');
    let by: string | undefined;
    const { until } = action;
    try {
      await waitFor(
        env,
        until === undefined ? undefined : () => Boolean(template(env.ctx, until)),
        undefined,
        (done) => {
          open.set(index, (who) => {
            by = who;
            done();
          });
          return [() => open.delete(index)];
        },
      );
    } catch (error) {
      // Nobody failed to do it: the run ended first. After a run that got to its end, an optional
      // step stays open, so it can still be ticked off.
      if (!complete) onStep(index, 'waiting');
      throw error;
    }
    onStep(index, 'done', by === undefined ? {} : { by });
  };

  const step = async (index: number, action: Action): Promise<void> => {
    if (action.enabled === false) {
      onStep(index, 'skipped');
      return;
    }
    checkCancelled(env);
    if (actionKind(action) === 'manual') return manual(index, action as ManualAction);
    onStep(index, 'doing');
    let gaveUp: string | undefined;
    const own: RunEnv = {
      ...env,
      onRetry: (retry, message) => onStep(index, 'doing', { retry, message }),
      onGaveUp: (message) => (gaveUp ??= message),
    };
    try {
      await runStep(own, actions, index, true);
      if (gaveUp === undefined) onStep(index, 'done');
      else {
        // A wait inside it ran out of retries, and the rest of it went on: it didn't finish.
        onStep(index, 'failed', { message: gaveUp });
        failed++;
      }
    } catch (error) {
      if (error instanceof RunStopped) {
        onStep(
          index,
          error.failed ? 'failed' : 'done',
          error.failed ? { message: error.message } : undefined,
        );
        throw error;
      }
      if (!(error instanceof ActionError)) {
        if (error instanceof RunCancelled) onStep(index, 'failed');
        throw error;
      }
      onStep(index, 'failed', { message: error.message });
      if (!error.proceed && !action.continue_on_error) throw new RunStopped(error.message, true);
      env.ctx.log.warn(`${env.name}: ${error.message}; going on`);
      failed++;
    }
  };

  const ids = new Map(actions.flatMap((a, i) => (a.id === undefined ? [] : [[a.id, i] as const])));
  const finished: Promise<void>[] = [];
  const required: Promise<void>[] = [];
  const optional: Promise<void>[] = [];
  const opened: Promise<void>[] = [];
  let before: Promise<void> = Promise.resolve();
  actions.forEach((action, index) => {
    const beside = action.after !== undefined;
    const ready = beside
      ? Promise.all(asList(action.after).map((id) => finished[ids.get(id) ?? -1])).then(noop)
      : before;
    const isOptional = isOptionalStep(action);
    const run = ready.then(() => step(index, action)).catch(isOptional ? rethrow : end);
    // Failures are reported through `ended`; these only say when to go on.
    run.catch(noop);
    finished[index] = run;
    (isOptional ? optional : required).push(run);
    // Registered after `step`, so it settles once the step has begun.
    if (isOptional) opened.push(ready.then(noop));
    if (!beside && !isOptional) before = run;
  });
  await Promise.allSettled(required);
  await Promise.allSettled(opened);
  outer.signal.removeEventListener('abort', abort);
  complete = !ended && !outer.signal.aborted;
  // What is still open was optional: stop watching it.
  abort();
  await Promise.allSettled(optional);
  if (ended) throw ended.error;
  return failed;
}

const rethrow = (error: unknown): never => {
  throw error;
};

/** A manual step the run doesn't wait for. */
export function isOptionalStep(action: Action): boolean {
  return (
    actionKind(action) === 'manual' &&
    (action as ManualAction).optional === true &&
    action.enabled !== false
  );
}

/** A step as its `run` state first shows it. */
export function describeStep(action: Action, all: Action[]): RunState['steps'][number] {
  const step = { title: describeAction(action).slice(0, 200), status: 'waiting' as const };
  const after =
    action.after === undefined
      ? undefined
      : asList(action.after)
          .map((id) => all.findIndex((a) => a.id === id))
          .filter((i) => i >= 0);
  const manual = actionKind(action) === 'manual' ? (action as ManualAction) : undefined;
  return {
    ...step,
    ...(after ? { after } : {}),
    ...(manual ? { manual: true } : {}),
    ...(manual?.optional ? { optional: true } : {}),
    ...(manual?.until === undefined ? {} : { auto: true }),
    ...(manual?.help === undefined ? {} : { help: manual.help }),
  };
}

/** A step's title for the progress screen: its `alias`, else a plain description. */
export function describeAction(action: Action): string {
  if (action.alias) return action.alias;
  const a = action as unknown as Record<string, unknown>;
  switch (actionKind(action)) {
    case 'action': {
      const target = a.target as { entity?: string | string[]; room?: string | string[] };
      const rooms = asList(target.room).map((room) => `room ${room}`);
      return `${String(a.action)} ${[...asList(target.entity), ...rooms].join(', ')}`;
    }
    case 'delay':
      return `Wait ${Math.round(durationToMs(a.delay as never) / 100) / 10} s`;
    case 'wait_template':
    case 'wait_for_trigger':
      return 'Wait';
    case 'condition':
      return 'Check';
    case 'scene':
      return `Scene ${String(a.scene)}`;
    case 'stop':
      return 'Stop';
    case 'manual':
      return String(a.manual);
    case 'parallel':
      return 'Together';
    default:
      return 'Steps';
  }
}
