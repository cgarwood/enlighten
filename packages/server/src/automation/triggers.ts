/**
 * Automation triggers. Each one is armed against the state store and the clock and calls
 * `fire` when it goes off; arming returns a function that disarms it.
 *
 * A state trigger never fires for an entity's first value: when the server starts, devices
 * connect and report their state, and that is not a change anyone made.
 */
import type { EntityDefinition, EntityId } from '@enlighten/core';
import { durationToMs, timeOfDaySeconds, type Trigger } from '@enlighten/core/automation';
import { entityView, expressionRefs, mapKey, readPath } from '@enlighten/core/dashboard';
import type { StoreEvent } from '../state/store.ts';
import { onWeekday } from './conditions.ts';
import { asList, matchesAny, template, type EngineContext } from './context.ts';

export type Disarm = () => void;
export type Fire = (description: string) => void;

/** The field each capability's main value is in, in the order an entity's main value is chosen. */
const PRIMARY_FIELDS: [capability: string, field: string][] = [
  ['power', 'state'],
  ['switch', 'on'],
  ['mute', 'muted'],
  ['transport', 'state'],
  ['source-select', 'selected'],
  ['status', 'value'],
  ['sensor', 'value'],
  ['number', 'value'],
  ['text', 'value'],
  ['datetime', 'value'],
  ['level', 'value'],
  ['climate', 'mode'],
  ['message', 'visible'],
  ['sequence', 'index'],
  ['run', 'state'],
];

/**
 * The path of an entity's main value, from its definition rather than its state, so the
 * value doesn't change meaning while the entity's capabilities report one by one.
 */
export function primaryPath(definition: EntityDefinition): string | undefined {
  const found = PRIMARY_FIELDS.find(([capability]) =>
    Object.hasOwn(definition.capabilities, capability),
  );
  return found && `${found[0]}.${found[1]}`;
}

function currentValue(ctx: EngineContext, id: EntityId, path: string | undefined): unknown {
  const snapshot = ctx.store.get(id);
  if (!snapshot) return undefined;
  const at = path ?? primaryPath(snapshot.definition);
  return at === undefined ? undefined : readPath(entityView(snapshot), at);
}

/** Entity ids a store event is about. */
function touched(event: StoreEvent): EntityId[] {
  switch (event.type) {
    case 'state':
      return [event.entityId];
    case 'entities':
      return event.upsert.map((s) => s.definition.id);
    case 'availability':
      return Object.keys(event.changes) as EntityId[];
    default:
      return [];
  }
}

/** Timers for `for:`: wait until a condition has held this long, per key. */
class Holds {
  readonly #timers = new Map<string, NodeJS.Timeout>();
  readonly ms: number | undefined;
  constructor(ms: number | undefined) {
    this.ms = ms;
  }

  /** Run `then` now, or after `ms` unless cancelled first. */
  start(key: string, then: () => void): void {
    this.cancel(key);
    if (this.ms === undefined) {
      then();
      return;
    }
    this.#timers.set(
      key,
      setTimeout(() => {
        this.#timers.delete(key);
        then();
      }, this.ms),
    );
  }

  cancel(key: string): void {
    clearTimeout(this.#timers.get(key));
    this.#timers.delete(key);
  }

  clear(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}

function resolveAll(ctx: EngineContext, refs: string | string[]): EntityId[] {
  const ids: EntityId[] = [];
  for (const ref of asList(refs)) {
    const id = ctx.resolve(ref);
    if (id) ids.push(id);
    else ctx.log.warn(`Trigger: no entity "${ref}"`);
  }
  return ids;
}

/** The next time one of `times` comes round on an allowed weekday, after `after`. */
export function nextTime(after: Date, times: string[], weekday?: string | string[]): Date {
  let best: Date | undefined;
  for (const time of times) {
    const seconds = timeOfDaySeconds(time);
    for (let day = 0; day <= 7; day++) {
      const candidate = new Date(after);
      candidate.setDate(candidate.getDate() + day);
      candidate.setHours(
        Math.floor(seconds / 3600),
        Math.floor(seconds / 60) % 60,
        seconds % 60,
        0,
      );
      if (candidate <= after || !onWeekday(candidate, weekday)) continue;
      if (!best || candidate < best) best = candidate;
      break;
    }
  }
  if (!best) throw new Error('No next time');
  return best;
}

export function armTrigger(ctx: EngineContext, trigger: Trigger, fire: Fire): Disarm {
  if (trigger.enabled === false) return () => {};
  switch (trigger.trigger) {
    case 'state': {
      const ids = resolveAll(ctx, trigger.entity);
      const holds = new Holds(trigger.for === undefined ? undefined : durationToMs(trigger.for));
      const last = new Map<EntityId, unknown>(
        ids.map((id) => [id, currentValue(ctx, id, trigger.value)]),
      );
      const unsubscribe = ctx.store.subscribe((event) => {
        for (const id of touched(event)) {
          if (!last.has(id)) continue;
          const previous = last.get(id);
          const next = currentValue(ctx, id, trigger.value);
          if (
            mapKey(next) === mapKey(previous) &&
            (previous === undefined) === (next === undefined)
          )
            continue;
          last.set(id, next);
          holds.cancel(id);
          // An entity's first value is where it starts, not a change.
          if (previous === undefined || next === undefined) continue;
          if (trigger.from !== undefined && !matchesAny(previous, trigger.from)) continue;
          if (trigger.not_from !== undefined && matchesAny(previous, trigger.not_from)) continue;
          if (trigger.to !== undefined && !matchesAny(next, trigger.to)) continue;
          if (trigger.not_to !== undefined && matchesAny(next, trigger.not_to)) continue;
          holds.start(id, () => fire(`${id} changed to ${JSON.stringify(next)}`));
        }
      });
      return () => {
        unsubscribe();
        holds.clear();
      };
    }

    case 'numeric_state': {
      const ids = resolveAll(ctx, trigger.entity);
      const holds = new Holds(trigger.for === undefined ? undefined : durationToMs(trigger.for));
      const inRange = (id: EntityId): boolean | undefined => {
        const raw = currentValue(ctx, id, trigger.value);
        const value = Number(raw);
        if (raw === undefined || raw === null || Number.isNaN(value)) return undefined;
        if (trigger.above !== undefined && !(value > trigger.above)) return false;
        if (trigger.below !== undefined && !(value < trigger.below)) return false;
        return true;
      };
      const last = new Map(ids.map((id) => [id, inRange(id)]));
      const unsubscribe = ctx.store.subscribe((event) => {
        for (const id of touched(event)) {
          if (!last.has(id)) continue;
          const previous = last.get(id);
          const now = inRange(id);
          if (now === previous) continue;
          last.set(id, now);
          if (!now) holds.cancel(id);
          else if (previous === false) holds.start(id, () => fire(`${id} entered the range`));
        }
      });
      return () => {
        unsubscribe();
        holds.clear();
      };
    }

    case 'time': {
      const times = asList(trigger.at);
      let timer: NodeJS.Timeout | undefined;
      const schedule = (after: Date) => {
        const at = nextTime(after, times, trigger.weekday);
        timer = setTimeout(
          () => {
            fire(`it is ${at.toLocaleTimeString()}`);
            // From the planned time, so a timer that fires a moment early can't fire twice.
            schedule(new Date(Math.max(Date.now(), at.getTime()) + 500));
          },
          Math.max(0, at.getTime() - Date.now()),
        );
      };
      schedule(new Date());
      return () => clearTimeout(timer);
    }

    case 'template': {
      const refs = expressionRefs(trigger.value_template);
      const watched = new Set(refs.map((ref) => ctx.resolve(ref)).filter(Boolean));
      const holds = new Holds(trigger.for === undefined ? undefined : durationToMs(trigger.for));
      const evaluate = () => Boolean(template(ctx, trigger.value_template));
      let last = evaluate();
      const unsubscribe = ctx.store.subscribe((event) => {
        if (event.type === 'telemetry' || event.type === 'device-status') return;
        // With no entity named literally, any change might matter.
        if (watched.size > 0 && !touched(event).some((id) => watched.has(id))) return;
        const now = evaluate();
        if (now === last) return;
        last = now;
        if (now) holds.start('t', () => fire('the template turned true'));
        else holds.cancel('t');
      });
      return () => {
        unsubscribe();
        holds.clear();
      };
    }

    case 'startup':
      return ctx.onStartup(() => fire('the server started'));

    case 'device': {
      const deviceId = ctx.resolveDevice(trigger.device);
      if (!deviceId) {
        ctx.log.warn(`Trigger: no device "${trigger.device}"`);
        return () => {};
      }
      const holds = new Holds(trigger.for === undefined ? undefined : durationToMs(trigger.for));
      const wanted = trigger.to === 'connected';
      let last = ctx.store.deviceStatus(deviceId)?.status === 'ok';
      const unsubscribe = ctx.store.subscribe((event) => {
        if (event.type !== 'device-status' || event.deviceId !== deviceId) return;
        const now = event.status === 'ok';
        if (now === last) return;
        last = now;
        if (now === wanted) holds.start('d', () => fire(`${trigger.device} ${trigger.to}`));
        else holds.cancel('d');
      });
      return () => {
        unsubscribe();
        holds.clear();
      };
    }
  }
}
