/** Evaluating automation conditions against live state and the server's clock. */
import { timeOfDaySeconds, WEEKDAYS, type Condition } from '@enlighten/core/automation';
import {
  asList,
  matchesAny,
  nameOf,
  show,
  template,
  valueOf,
  viewOf,
  type EngineContext,
} from './context.ts';

function secondsOfDay(now: Date): number {
  return now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
}

/** Whether `now` falls on one of the weekdays (every day when none are given). */
export function onWeekday(now: Date, weekday: string | string[] | undefined): boolean {
  const days = asList(weekday);
  return days.length === 0 || days.includes(WEEKDAYS[now.getDay()]!);
}

export function checkCondition(ctx: EngineContext, condition: Condition, now: Date): boolean {
  if (typeof condition === 'string') return Boolean(template(ctx, condition));
  // A disabled condition is skipped, so it never blocks.
  if (condition.enabled === false) return true;
  switch (condition.condition) {
    case 'state': {
      const results = asList(condition.entity).map((ref) => {
        const view = viewOf(ctx, ref);
        if (!view) return false;
        // `unavailable` matches an entity whose device is offline, as in Home Assistant.
        if (asList(condition.state).includes('unavailable') && !view.online) return true;
        return matchesAny(valueOf(view, condition.value), condition.state);
      });
      return condition.match === 'any' ? results.some(Boolean) : results.every(Boolean);
    }
    case 'numeric_state':
      return asList(condition.entity).every((ref) => {
        const value = Number(valueOf(viewOf(ctx, ref), condition.value));
        if (Number.isNaN(value)) return false;
        if (condition.above !== undefined && !(value > condition.above)) return false;
        if (condition.below !== undefined && !(value < condition.below)) return false;
        return true;
      });
    case 'time': {
      if (!onWeekday(now, condition.weekday)) return false;
      const t = secondsOfDay(now);
      const after = condition.after === undefined ? undefined : timeOfDaySeconds(condition.after);
      const before =
        condition.before === undefined ? undefined : timeOfDaySeconds(condition.before);
      if (after !== undefined && before !== undefined && after > before) {
        return t >= after || t < before; // spans midnight
      }
      if (after !== undefined && t < after) return false;
      if (before !== undefined && t >= before) return false;
      return true;
    }
    case 'template':
      return Boolean(template(ctx, condition.value_template));
    case 'and':
      return asList(condition.conditions).every((c) => checkCondition(ctx, c, now));
    case 'or':
      return asList(condition.conditions).some((c) => checkCondition(ctx, c, now));
    case 'not':
      return !asList(condition.conditions).some((c) => checkCondition(ctx, c, now));
  }
}

/** What a condition wants and what there is instead, for one that doesn't hold. */
function whyNot(ctx: EngineContext, condition: Condition, now: Date): string {
  if (typeof condition === 'string') return `${condition} isn't true`;
  if (condition.alias) return `"${condition.alias}" doesn't hold`;
  const failing = (conditions: Condition | Condition[]) =>
    asList(conditions).filter((c) => !checkCondition(ctx, c, now));
  switch (condition.condition) {
    case 'state':
    case 'numeric_state': {
      // The first that isn't as wanted.
      const wrong =
        asList(condition.entity).find(
          (ref) => !checkCondition(ctx, { ...condition, entity: ref }, now),
        ) ?? '';
      const view = viewOf(ctx, wrong);
      if (!view) return `there is no "${wrong}"`;
      const value = valueOf(view, condition.value);
      const is = value === undefined ? 'has no value' : `is ${show(value)}`;
      if (condition.condition === 'state') {
        return `${nameOf(ctx, wrong)} ${is}, not ${asList(condition.state).map(show).join(' or ')}`;
      }
      const wanted = [
        ...(condition.above === undefined ? [] : [`above ${condition.above}`]),
        ...(condition.below === undefined ? [] : [`below ${condition.below}`]),
      ];
      return `${nameOf(ctx, wrong)} ${is}, not ${wanted.join(' and ')}`;
    }
    case 'time': {
      const wanted = [
        ...(condition.after === undefined ? [] : [`after ${condition.after}`]),
        ...(condition.before === undefined ? [] : [`before ${condition.before}`]),
        ...(condition.weekday === undefined ? [] : [`on ${asList(condition.weekday).join(', ')}`]),
      ];
      return `it wasn't ${wanted.join(' ')}`;
    }
    case 'template':
      return `${condition.value_template} isn't true`;
    case 'and':
      return whyNot(ctx, failing(condition.conditions)[0]!, now);
    case 'or':
      return failing(condition.conditions)
        .map((c) => whyNot(ctx, c, now))
        .join(', and ');
    case 'not':
      return 'something under "not" holds';
  }
}

/** Why the conditions don't hold; undefined when they do. */
export function whyConditionsFail(
  ctx: EngineContext,
  conditions: Condition | Condition[] | undefined,
  now = new Date(),
): string | undefined {
  const failed = asList(conditions).find((c) => !checkCondition(ctx, c, now));
  return failed === undefined ? undefined : whyNot(ctx, failed, now);
}

/** All must hold; none given holds. */
export function checkConditions(
  ctx: EngineContext,
  conditions: Condition | Condition[] | undefined,
  now = new Date(),
): boolean {
  return asList(conditions).every((c) => checkCondition(ctx, c, now));
}
