/**
 * What dashboard expressions and state maps see of an entity: its name, whether it is online,
 * each capability's state under the capability's name, and one primary `value`.
 *
 * ```
 * { id, name, online: true, reason: null, value: false,
 *   level: { value: 0.84, db: 0 }, mute: { muted: false } }
 * ```
 */
import type { EntitySnapshot, EntityState } from '../entity.ts';

export interface EntityView {
  id: string;
  name: string;
  online: boolean;
  reason: string | null;
  /** The entity's main value; see {@link primaryValue}. */
  value: unknown;
  [capability: string]: unknown;
}

/**
 * The value a state map matches on when it doesn't name one, by the first capability the entity
 * has: power state, switch on, mute muted, transport state, selected source, status text,
 * sensor / number / text / datetime value, level, climate mode, message shown, the
 * sequence's index, a routine's run state, whether a checklist is complete, then a live button's text. (An automation has a switch, so its primary
 * value is whether it is enabled; read `run.state` for whether it is running.)
 */
export function primaryValue(state: EntityState): unknown {
  if (state.power) return state.power.state;
  if (state.switch) return state.switch.on;
  if (state.mute) return state.mute.muted;
  if (state.transport) return state.transport.state;
  if (state['source-select']) return state['source-select'].selected;
  if (state.status) return state.status.value;
  if (state.sensor) return state.sensor.value;
  if (state.number) return state.number.value;
  if (state.text) return state.text.value;
  if (state.datetime) return state.datetime.value;
  if (state.level) return state.level.value;
  if (state.climate) return state.climate.mode;
  if (state.message) return state.message.visible;
  if (state.sequence) return state.sequence.index;
  if (state.run) return state.run.state;
  if (state.checklist) return state.checklist.complete;
  if (state.button) return state.button.text;
  return null;
}

export function entityView(snapshot: EntitySnapshot): EntityView {
  return {
    ...snapshot.state,
    id: snapshot.definition.id,
    name: snapshot.definition.name,
    online: snapshot.availability.online,
    reason: snapshot.availability.reason ?? null,
    value: primaryValue(snapshot.state),
  };
}

/** Read a dotted path such as `mute.muted` or `source-select.selected`. */
export function readPath(value: unknown, path: string): unknown {
  let node = value;
  for (const part of path.split('.')) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

/** State map keys are strings: `true`, `false`, `null` and numbers are matched as text. */
export function mapKey(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
