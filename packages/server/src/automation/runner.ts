/**
 * Runs a routine's actions: commands through the router, waits, branches and loops, as in a
 * Home Assistant script.
 *
 * A failing action stops the run unless it says `continue_on_error`. A wait that times out goes
 * on (marked failed) unless it says `continue_on_timeout: false`. Either way the progress
 * screen shows which steps didn't finish, so one projector that won't wake is visible without
 * stopping the rest of the room.
 */
import type { CommandOrigin, RunStepStatus } from '@enlighten/core';
import {
  actionKind,
  durationToMs,
  type Action,
  type CallAction,
  type ChooseAction,
  type Condition,
  type IfAction,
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
  await Promise.all(
    asList(action.target.entity).map(async (ref) => {
      const entityId = env.ctx.resolve(ref);
      if (!entityId) {
        failures.push(`no entity "${ref}"`);
        return;
      }
      const result = await env.ctx.execute(
        { entityId, capability, action: name, params },
        env.origin,
      );
      if (!result.ok) failures.push(`${ref}: ${result.error.message}`);
    }),
  );
  if (failures.length > 0) throw new ActionError(`${action.action}: ${failures.join('; ')}`);
}

async function wait(env: RunEnv, action: WaitTemplateAction | WaitTriggerAction): Promise<void> {
  const timeoutMs = action.timeout === undefined ? undefined : durationToMs(action.timeout);
  const happened =
    'wait_template' in action
      ? await waitFor(env, () => Boolean(template(env.ctx, action.wait_template)), timeoutMs)
      : await waitFor(env, undefined, timeoutMs, (done) =>
          asList(action.wait_for_trigger).map((trigger) => armTrigger(env.ctx, trigger, done)),
        );
  if (!happened) {
    throw new ActionError('Timed out waiting', action.continue_on_timeout !== false);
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
    default:
      throw new ActionError('Unknown action');
  }
}

/** Run nested actions; a failure stops them unless the failing action says to go on. */
async function runNested(env: RunEnv, actions: Action | Action[]): Promise<void> {
  for (const action of asList(actions)) {
    if (action.enabled === false) continue;
    try {
      await runAction(env, action);
    } catch (error) {
      if (!(error instanceof ActionError)) throw error;
      if (!error.proceed && !action.continue_on_error) throw error;
      env.ctx.log.warn(`${env.name}: ${error.message}; going on`);
    }
  }
}

/**
 * Run a routine's top-level steps, reporting each one's status. Returns how many steps failed
 * without stopping the run.
 */
export async function runSteps(
  env: RunEnv,
  actions: Action[],
  onStep: (index: number, status: RunStepStatus, message?: string) => void,
): Promise<number> {
  let failed = 0;
  for (const [index, action] of actions.entries()) {
    if (action.enabled === false) {
      onStep(index, 'skipped');
      continue;
    }
    onStep(index, 'doing');
    try {
      await runAction(env, action);
      onStep(index, 'done');
    } catch (error) {
      if (error instanceof RunStopped) {
        onStep(index, error.failed ? 'failed' : 'done', error.failed ? error.message : undefined);
        throw error;
      }
      if (!(error instanceof ActionError)) {
        if (error instanceof RunCancelled) onStep(index, 'failed');
        throw error;
      }
      onStep(index, 'failed', error.message);
      if (!error.proceed && !action.continue_on_error) throw new RunStopped(error.message, true);
      env.ctx.log.warn(`${env.name}: ${error.message}; going on`);
      failed++;
    }
  }
  return failed;
}

/** A step's title for the progress screen: its `alias`, else a plain description. */
export function describeAction(action: Action): string {
  if (action.alias) return action.alias;
  const a = action as unknown as Record<string, unknown>;
  switch (actionKind(action)) {
    case 'action': {
      const target = asList((a.target as { entity: string | string[] }).entity).join(', ');
      return `${String(a.action)} ${target}`;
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
    case 'parallel':
      return 'Together';
    default:
      return 'Steps';
  }
}
