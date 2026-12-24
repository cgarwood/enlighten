/**
 * Retrying a wait: `on_timeout: retry` resends the step before the wait (or, with `retry_from`,
 * every step from an earlier one), then waits again, up to `retries` times.
 *
 * What may be resent is decided here, so the server's checks, the runner and the editor agree:
 * only steps of the same list as the wait (never into or out of a branch), never manual steps
 * (a person did those), and at the top level never steps that run beside the others (`after`).
 */
import {
  actionKind,
  type Action,
  type WaitTemplateAction,
  type WaitTriggerAction,
} from './schema.ts';

/** How many times a wait with `on_timeout: retry` resends, unless it says `retries`. */
export const DEFAULT_RETRIES = 2;

export type WaitAction = Action & (WaitTemplateAction | WaitTriggerAction);

/** A wait whose timeout resends the steps before it. */
export function isRetryWait(action: Action): action is WaitAction {
  const kind = actionKind(action);
  return (
    (kind === 'wait_template' || kind === 'wait_for_trigger') &&
    (action as WaitAction).on_timeout === 'retry'
  );
}

/** Whether a timed-out wait goes on with the next step (once any retries have run out). */
export function continuesOnTimeout(action: WaitTemplateAction | WaitTriggerAction): boolean {
  if (action.on_timeout === 'continue') return true;
  if (action.on_timeout === 'abort') return false;
  // A retry that runs out stops the run unless the step says to go on; a plain wait goes on, as
  // in Home Assistant.
  if (action.on_timeout === 'retry') return action.continue_on_timeout === true;
  return action.continue_on_timeout !== false;
}

/**
 * The index of the first step a retrying wait resends: `list[from..index)` is resent. A string
 * says why there is nothing it can resend. `topLevel`: the list is a routine's own steps, where
 * `retry_from` may name an `id`.
 */
export function retryStart(list: Action[], index: number, topLevel: boolean): number | string {
  const wait = list[index] as WaitAction | undefined;
  if (!wait) return 'no such step';
  const name = wait.retry_from;
  let from: number;
  if (name === undefined) {
    from = index - 1;
    while (from >= 0 && list[from]!.enabled === false) from--;
    if (from < 0) {
      return 'on_timeout: retry resends the step before the wait, and there is none. Put the step to resend just before it, in the same list';
    }
  } else {
    const named = (a: Action) => (topLevel && a.id === name) || a.alias === name;
    from = list.slice(0, index).findLastIndex(named);
    if (from < 0) {
      const later = list.slice(index).some(named);
      return later
        ? `retry_from: "${name}" comes after the wait; it has to be earlier`
        : `retry_from: no earlier step in the same list has the ${topLevel ? 'id or ' : ''}alias "${name}"`;
    }
  }
  if (topLevel && wait.after !== undefined) {
    return 'on_timeout: retry doesn’t work on a step with after. Put the wait and the steps it resends in a sequence';
  }
  for (const step of list.slice(from, index)) {
    if (step.enabled === false) continue;
    const title = step.alias ?? step.id ?? (step as Partial<Record<'manual', string>>).manual;
    const which = title ? ` ("${title}")` : '';
    if (actionKind(step) === 'manual') {
      return `on_timeout: retry can’t resend a manual step${which}: a person did it. Start the retry after it with retry_from`;
    }
    if (topLevel && step.after !== undefined) {
      return `on_timeout: retry can’t resend a step that runs beside the others${which}. Put the wait and the steps it resends in a sequence`;
    }
  }
  return from;
}

export interface RetryProblem {
  /** Path to the wait from the list of steps, e.g. `[3, 'sequence', 1]`. */
  path: (string | number)[];
  /** The key to point at. */
  key: string;
  message: string;
}

/**
 * Every retrying wait in a routine's steps that has nothing it can resend. Run on steps that
 * have passed the schema.
 */
export function retryProblems(steps: Action | Action[]): RetryProblem[] {
  const problems: RetryProblem[] = [];
  const list = (actions: Action | Action[], path: (string | number)[], topLevel: boolean) => {
    if (!Array.isArray(actions)) {
      one(actions, path, [actions], 0, topLevel);
      return;
    }
    actions.forEach((action, i) => one(action, [...path, i], actions, i, topLevel));
  };
  const one = (
    action: Action,
    path: (string | number)[],
    siblings: Action[],
    index: number,
    topLevel: boolean,
    branch = false,
  ) => {
    if (isRetryWait(action)) {
      const start = retryStart(siblings, index, topLevel);
      if (typeof start === 'string') {
        const key = action.retry_from !== undefined ? 'retry_from' : 'on_timeout';
        const message = branch
          ? 'on_timeout: retry has nothing to resend in a branch of its own. Make the branch a sequence: the step to resend, then the wait'
          : start;
        problems.push({ path, key, message });
      }
    }
    const a = action as unknown as Record<string, unknown>;
    switch (actionKind(action)) {
      case 'if':
        list(a.then as Action[], [...path, 'then'], false);
        if (a.else !== undefined) list(a.else as Action[], [...path, 'else'], false);
        break;
      case 'choose':
        (a.choose as { sequence: Action[] }[]).forEach((option, i) =>
          list(option.sequence, [...path, 'choose', i, 'sequence'], false),
        );
        if (a.default !== undefined) list(a.default as Action[], [...path, 'default'], false);
        break;
      case 'repeat':
        list((a.repeat as { sequence: Action[] }).sequence, [...path, 'repeat', 'sequence'], false);
        break;
      case 'sequence':
        list(a.sequence as Action[], [...path, 'sequence'], false);
        break;
      case 'parallel':
        // Each branch is a list of its own: a wait there can't resend another branch.
        (a.parallel as Action[]).forEach((branch, i) =>
          one(branch, [...path, 'parallel', i], [branch], 0, false, true),
        );
        break;
    }
  };
  list(steps, [], true);
  return problems;
}
