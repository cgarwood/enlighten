/**
 * What every simulator profile shares: timers that are cleared on disconnect, the confirmation
 * delay, config readers and a few small helpers.
 */
import {
  DriverError,
  type BrowseResult,
  type CapabilityMeta,
  type ClockState,
  type DeviceConfig,
  type DriverAsset,
  type DriverContext,
  type LocalBrowseRequest,
  type LocalCommand,
} from '@enlighten/core';

/** One simulated device. Created once per profile and kept across reconnects. */
export interface SimProfile {
  /** Declare the entities, report every state and start any timers. Called on each connect. */
  start(config: DeviceConfig): void;
  /** Accept a command; the new state must be reported later, through `env.later`. */
  handleCommand(command: LocalCommand): void;
  /** Answer a browse request, for profiles with `browse` entities. */
  browse?(request: LocalBrowseRequest): Promise<BrowseResult>;
  /** Serve an asset (a thumbnail) named in state or a browse answer. */
  asset?(path: string): Promise<DriverAsset>;
}

export type ProfileFactory = (env: SimEnv) => SimProfile;

/** The world a profile runs in. Timers made here stop when the device disconnects. */
export class SimEnv {
  readonly ctx: DriverContext;
  /** How long the simulated device takes to confirm each change. */
  latencyMs = 150;
  readonly #timers = new Set<NodeJS.Timeout>();
  readonly #intervals = new Set<NodeJS.Timeout>();

  constructor(ctx: DriverContext) {
    this.ctx = ctx;
  }

  /** Run `fn` after `delay` (the confirmation delay by default), as if the device answered. */
  later(fn: () => void, delay = this.latencyMs): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      fn();
    }, delay);
    this.#timers.add(timer);
    return timer;
  }

  cancel(timer: NodeJS.Timeout | undefined): void {
    if (!timer) return;
    clearTimeout(timer);
    this.#timers.delete(timer);
  }

  every(fn: () => void, ms: number): void {
    this.#intervals.add(setInterval(fn, ms));
  }

  /** Stop every timer and interval. */
  stop(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    for (const interval of this.#intervals) clearInterval(interval);
    this.#timers.clear();
    this.#intervals.clear();
  }
}

export function readNumber(config: DeviceConfig, id: string, fallback: number): number {
  const value = Number(config[id] ?? fallback);
  return Number.isFinite(value) ? value : fallback;
}

export function readBoolean(config: DeviceConfig, id: string, fallback: boolean): boolean {
  const value = config[id];
  return typeof value === 'boolean' ? value : fallback;
}

export const unknownEntity = (entity: string) =>
  new DriverError('unknown_entity', `No entity "${entity}"`);

export const unsupported = (command: LocalCommand) =>
  new DriverError('unsupported', `${command.entity} can't ${command.capability}.${command.action}`);

// --- meters --------------------------------------------------------------------------------------

export const METER_FLOOR = -60;

export const STEREO_METER: CapabilityMeta<'meter'> = {
  channels: ['L', 'R'],
  unit: 'dBFS',
  range: { min: METER_FLOOR, max: 0 },
};

/** Move a stereo meter towards `target` dBFS with noise: fast attack, slow release. */
export function stepMeter(current: [number, number], target: number): [number, number] {
  return current.map((value) => {
    const noisy = target <= METER_FLOOR ? METER_FLOOR : target + (Math.random() * 12 - 6);
    const next = noisy > value ? noisy : value - 1.5;
    return Math.max(METER_FLOOR, Math.min(0, next));
  }) as [number, number];
}

// --- clocks ----------------------------------------------------------------------------------------

/** A playhead clock at `ms`, moving if `playing`. */
export function playhead(ms: number, playing: boolean, durationMs?: number): ClockState {
  return {
    kind: 'playhead',
    ms: Math.max(0, ms),
    at: Date.now(),
    rate: playing ? 1 : 0,
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

/** A pseudo-random whole number in `min`..`max`. */
export const randomInt = (min: number, max: number) =>
  min + Math.floor(Math.random() * (max - min + 1));
