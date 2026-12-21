/**
 * Events: incoming protocol messages (a MIDI note, a changed DMX channel, a RossTalk `GPI 5`)
 * that automations react to.
 *
 * Nobody configures what to listen for: an automation's trigger *is* the listener. When
 * triggers are armed, the server sends each device the filters its entities are watched with;
 * the driver host in the device's process passes on only events some filter matches, so an
 * Art-Net stream at 44 frames a second costs nothing outside the driver unless an automation
 * watches it. The server matches each event again, per trigger, with the same function.
 */
import type { EventCapabilityType } from './capabilities.ts';

/** A trigger's filter: its fields other than `trigger`, `entity` and `enabled`. */
export type EventFilter = Record<string, unknown>;

/** What one entity's events are watched for. A driver receives the current list. */
export interface EventSubscription {
  key: string;
  capability: EventCapabilityType;
  filters: EventFilter[];
}

function sameScalar(actual: unknown, wanted: unknown): boolean {
  if (typeof actual === 'string' && typeof wanted === 'string') {
    return actual.toLowerCase() === wanted.toLowerCase();
  }
  // Compared as text so `args: 5` matches the RossTalk args "5".
  return actual !== undefined && String(actual) === String(wanted);
}

function inRange(value: unknown, above: unknown, below: unknown): boolean {
  if (typeof value !== 'number') return false;
  if (typeof above === 'number' && !(value > above)) return false;
  if (typeof below === 'number' && !(value < below)) return false;
  return true;
}

/**
 * Whether an event matches a filter. Every field the filter gives must equal the event's (one
 * value, or any of a list; text ignores case). `above` and `below` test the event's `value`
 * and match only when it *enters* the range: if the event's `previous` value was already in
 * range, it doesn't match, so a fader held above a threshold fires once, not on every move.
 */
export function matchEvent(filter: EventFilter, event: Record<string, unknown>): boolean {
  for (const [field, wanted] of Object.entries(filter)) {
    if (field === 'above' || field === 'below' || wanted === undefined) continue;
    const actual = event[field];
    const ok = Array.isArray(wanted)
      ? wanted.some((w) => sameScalar(actual, w))
      : sameScalar(actual, wanted);
    if (!ok) return false;
  }
  const { above, below } = filter;
  if (above === undefined && below === undefined) return true;
  if (!inRange(event.value, above, below)) return false;
  return !inRange(event.previous, above, below);
}

/** Whether any listener of `key`'s `capability` wants this event. */
export function anyListenerMatches(
  listeners: readonly EventSubscription[],
  key: string,
  capability: string,
  event: Record<string, unknown>,
): boolean {
  return listeners.some(
    (l) =>
      l.key === key && l.capability === capability && l.filters.some((f) => matchEvent(f, event)),
  );
}
