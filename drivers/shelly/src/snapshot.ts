/**
 * What the driver knows about a Shelly, in one shape for every generation, and the pure
 * functions that build it from the devices' own JSON:
 *
 * - Gen2 and later: https://shelly-api-docs.shelly.cloud/gen2/ (`Shelly.GetConfig`,
 *   `Shelly.GetStatus`, with components keyed `switch:0`, `input:0`, …)
 * - Gen1: https://shelly-api-docs.shelly.cloud/gen1/ (`/settings`, `/status`)
 */
import type { LocalEntityDefinition } from '@enlighten/core';

export type Json = Record<string, unknown>;

export interface Relay {
  /** The device's own id, from 0. */
  id: number;
  name: string;
  /** `null` when the device doesn't say. */
  on: boolean | null;
  /** Watts; `undefined` if this relay has no meter, `null` if the meter has no reading. */
  power: number | null | undefined;
}

export interface Input {
  id: number;
  name: string;
  on: boolean | null;
}

export interface Snapshot {
  relays: Relay[];
  inputs: Input[];
  /** Faults to show on the device, in words. */
  problems: string[];
}

export const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const object = (value: unknown): Json => (isObject(value) ? value : {});
const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
const bool = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);
const watts = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 10) / 10 : null;

const COVER_MODE =
  'It is set up to drive a shutter or curtain, so it has no relays to switch. Change its profile to Switch (Relay on Gen1) on the Shelly.';

const FAULTS: Record<string, string> = {
  overtemp: 'too hot',
  overpower: 'overloaded (too much power)',
  overvoltage: 'supply voltage too high',
  undervoltage: 'supply voltage too low',
};

/** With one relay, the device's own name says best what it switches. */
function relayName(own: unknown, device: string | undefined, id: number, count: number): string {
  return text(own) ?? (count === 1 ? (device ?? 'Relay') : `Relay ${id + 1}`);
}

/** The ids of a component type, in order: `switch:0`, `switch:1` → 0, 1. */
function componentIds(status: Json, type: string): number[] {
  return Object.keys(status)
    .map((key) => new RegExp(`^${type}:(\\d+)$`).exec(key)?.[1])
    .filter((id) => id !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
}

export function gen2Snapshot(config: Json, status: Json): Snapshot {
  const deviceName = text(object(object(config.sys).device).name);
  const problems: string[] = [];

  const switches = componentIds(status, 'switch');
  const relays = switches.map((id): Relay => {
    const state = object(status[`switch:${id}`]);
    const name = relayName(object(config[`switch:${id}`]).name, deviceName, id, switches.length);
    for (const error of Array.isArray(state.errors) ? state.errors : []) {
      problems.push(`${name}: ${FAULTS[String(error)] ?? String(error)}`);
    }
    return {
      id,
      name,
      on: bool(state.output),
      power: 'apower' in state ? watts(state.apower) : undefined,
    };
  });

  // Only inputs that hold a position. A button has events rather than state.
  const inputs = componentIds(status, 'input').flatMap((id): Input[] => {
    const settings = object(config[`input:${id}`]);
    if (settings.type !== 'switch' || settings.enable === false) return [];
    return [
      {
        id,
        name: text(settings.name) ?? `Input ${id + 1}`,
        on: bool(object(status[`input:${id}`]).state),
      },
    ];
  });

  if (relays.length === 0 && componentIds(status, 'cover').length > 0) problems.push(COVER_MODE);
  return { relays, inputs, problems };
}

/**
 * Lay a `NotifyStatus` over the known status. It holds only what changed, a component at a
 * time; `null` means the component or field is gone.
 */
export function mergeStatus(status: Json, params: Json): Json {
  const next = { ...status };
  for (const [key, change] of Object.entries(params)) {
    if (key === 'ts') continue;
    if (change === null) delete next[key];
    else if (isObject(change)) next[key] = { ...object(next[key]), ...change };
    else next[key] = change;
  }
  return next;
}

/** Shelly 1 and 1L have no meter: they report a constant someone typed in. */
const NO_REAL_METER = new Set(['SHSW-1', 'SHSW-L']);

export function gen1Snapshot(type: string, settings: Json, status: Json): Snapshot {
  const problems: string[] = [];
  if (status.overtemperature === true) problems.push('Too hot');
  // A 2 or 2.5 driving a shutter still lists its relays, but they must not be switched singly.
  if (settings.mode === 'roller') {
    return { relays: [], inputs: [], problems: [...problems, COVER_MODE] };
  }

  const states = objects(status.relays);
  const names = objects(settings.relays);
  const meters = objects(status.meters);
  // Shelly 2 has one meter for both relays, which says nothing about either.
  const metered = !NO_REAL_METER.has(type) && meters.length === states.length;
  const relays = states.map((state, id): Relay => {
    const name = relayName(names[id]?.name, text(settings.name), id, states.length);
    if (state.overpower === true) problems.push(`${name}: ${FAULTS.overpower}`);
    const meter = meters[id];
    return {
      id,
      name,
      on: bool(state.ison),
      power: metered ? (meter?.is_valid === false ? null : watts(meter?.power)) : undefined,
    };
  });
  return { relays, inputs: [], problems };
}

// Numbered from 1, as on the devices' terminals and in the Shelly app.
export const relayKey = (id: number) => `relay${id + 1}`;
export const powerKey = (id: number) => `relay${id + 1}-power`;
export const inputKey = (id: number) => `input${id + 1}`;

export function entitiesOf(snapshot: Snapshot): LocalEntityDefinition[] {
  return [
    ...snapshot.relays.flatMap(({ id, name, power }): LocalEntityDefinition[] => [
      { key: relayKey(id), name, capabilities: { switch: {} } },
      ...(power === undefined
        ? []
        : [
            {
              key: powerKey(id),
              name: `${name} power`,
              capabilities: { sensor: { unit: 'W', deviceClass: 'power' } },
            },
          ]),
    ]),
    ...snapshot.inputs.map(({ id, name }): LocalEntityDefinition => ({
      key: inputKey(id),
      name,
      capabilities: { sensor: {} },
    })),
  ];
}
