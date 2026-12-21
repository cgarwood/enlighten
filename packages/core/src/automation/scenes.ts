/**
 * Turning a scene's target states into commands: `mute: true` becomes `mute.set { muted: true }`.
 */
import {
  isCapabilityType,
  validateActionParams,
  type CapabilityType,
  type ValidationResult,
} from '../capabilities.ts';

export interface SceneCommand {
  capability: CapabilityType;
  action: string;
  params: Record<string, unknown>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A capability's main field, which a bare value in a scene sets. */
const MAIN_FIELD: Partial<Record<CapabilityType, string>> = {
  level: 'value',
  mute: 'muted',
  power: 'state',
  switch: 'on',
  'source-select': 'selected',
  number: 'value',
  text: 'value',
  datetime: 'value',
  transport: 'state',
  message: 'visible',
  sequence: 'index',
};

const TRANSPORT_ACTIONS: Record<string, string> = {
  playing: 'play',
  paused: 'pause',
  stopped: 'stop',
};

function commandsFor(capability: CapabilityType, state: Record<string, unknown>): SceneCommand[] {
  const one = (action: string, params: Record<string, unknown>) => [{ capability, action, params }];
  switch (capability) {
    case 'level':
    case 'number':
    case 'text':
    case 'datetime':
      return one('set', { value: state.value });
    case 'mute':
      return one('set', { muted: state.muted });
    case 'power':
      return one('set', { state: state.state });
    case 'switch':
      // `on` and `off`, as Home Assistant writes them, read as text in YAML.
      return one('set', { on: state.on === 'on' ? true : state.on === 'off' ? false : state.on });
    case 'source-select':
      return one('select', { option: state.selected ?? state.option });
    case 'sequence':
      return one('go', { index: state.index });
    case 'transport': {
      const action = TRANSPORT_ACTIONS[String(state.state)];
      if (!action) throw new Error('transport is playing, paused or stopped');
      return one(action, {});
    }
    case 'message':
      return state.visible === false
        ? one('hide', {})
        : one('show', isObject(state.fields) ? { fields: state.fields } : {});
    case 'color':
      if (state.kelvin !== undefined) return one('setTemperature', { kelvin: state.kelvin });
      return one('setHs', { hue: state.hue, saturation: state.saturation });
    case 'climate': {
      const out: SceneCommand[] = [];
      if (state.mode !== undefined)
        out.push({ capability, action: 'setMode', params: { mode: state.mode } });
      if (state.target !== undefined) {
        out.push({ capability, action: 'setTarget', params: { target: state.target } });
      } else if (state.targetLow !== undefined || state.targetHigh !== undefined) {
        out.push({
          capability,
          action: 'setTarget',
          params: { targetLow: state.targetLow, targetHigh: state.targetHigh },
        });
      }
      if (out.length === 0) throw new Error('give mode, target, or targetLow and targetHigh');
      return out;
    }
    default:
      throw new Error(`a scene can't set ${capability}`);
  }
}

/**
 * The commands that bring one entity to its scene states, e.g.
 * `{ mute: true, level: 0.75 }` → `mute.set`, `level.set`. Every command's parameters are checked.
 */
export function sceneCommands(states: Record<string, unknown>): ValidationResult<SceneCommand[]> {
  const out: SceneCommand[] = [];
  for (const [capability, given] of Object.entries(states)) {
    if (!isCapabilityType(capability)) {
      return { ok: false, error: `"${capability}" is not a capability` };
    }
    const field = MAIN_FIELD[capability];
    const state = isObject(given) ? given : field ? { [field]: given } : undefined;
    if (!state) return { ok: false, error: `${capability}: give its state as an object` };
    let commands: SceneCommand[];
    try {
      commands = commandsFor(capability, state);
    } catch (error) {
      return { ok: false, error: `${capability}: ${(error as Error).message}` };
    }
    for (const command of commands) {
      const params = Object.fromEntries(
        Object.entries(command.params).filter(([, v]) => v !== undefined),
      );
      const checked = validateActionParams(capability, command.action, params);
      if (!checked.ok) return { ok: false, error: `${capability}: ${checked.error}` };
      out.push({ ...command, params: checked.value as Record<string, unknown> });
    }
  }
  return { ok: true, value: out };
}
