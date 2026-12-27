/**
 * Tells a device that is off from one that has a problem.
 *
 * Nothing on the network can say why a device doesn't answer, so an admin says what powers it: an
 * outlet of a sequencer, a smart plug. While that is off the device is "off", not failing; when it
 * comes on, the device gets its start-up time to connect. Gear that nothing here switches can be
 * marked "may be off" instead. A device that is connected is always online, whatever its outlet says.
 *
 * The state store asks `judge` before it announces a device's status, so panels and automations
 * never see a wrong reason first.
 */
import { parseEntityId, type DeviceHealth, type DeviceStatus } from '@enlighten/core';
import { isConnectedStatus, type StateStore, type StoreEvent } from './store.ts';

export const DEFAULT_STARTUP_SECONDS = 120;

/** An outlet can report that it is off a moment after its device was lost. */
const SETTLE_MS = 10_000;

export interface PowerSettings {
  /** What powers it, as `<device id>/<entity key>`. All must be on for the device to run. */
  poweredBy: string[];
  /** How long it may take to connect after power comes on. */
  startupSeconds: number | null;
  /** Not reaching it is normal: it can be switched off where nothing here would know. */
  mayBeOff: boolean;
}

/** What a device's process should know about its power. */
export type PowerHint = { on: false } | { on: true; startupMs: number };

export interface PowerMonitorOptions {
  store: StateStore;
  onPower: (deviceId: string, hint: PowerHint) => void;
  settleMs?: number;
  now?: () => number;
}

type Supply =
  | { state: 'on' | 'unknown' }
  | { state: 'off' | 'maybe-off' | 'starting' | 'connecting'; reason?: string | undefined }
  | { state: 'problem'; reason: string; behind?: string | undefined };

/** With several sources, the first of these that applies to any of them decides. */
const PRECEDENCE = ['off', 'maybe-off', 'problem', 'connecting', 'starting', 'on'] as const;

const UNREACHABLE: readonly DeviceStatus[] = ['connecting', 'disconnected', 'connection_failure'];

interface Track {
  /** When its power came on; undefined while that is off or was never seen on. */
  poweredSince?: number | undefined;
  wasOnline?: boolean;
  lostAt?: number | undefined;
  toldOff?: boolean;
  timer?: NodeJS.Timeout | undefined;
}

export class PowerMonitor {
  readonly #store: StateStore;
  readonly #onPower: PowerMonitorOptions['onPower'];
  readonly #settleMs: number;
  readonly #now: () => number;
  readonly #tracks = new Map<string, Track>();
  readonly #unsubscribe: () => void;
  #settings: ReadonlyMap<string, PowerSettings> = new Map();
  /** Devices by what powers them: by the source's `<device>/<key>`, and by its device. */
  #fedBy = new Map<string, Set<string>>();

  constructor(options: PowerMonitorOptions) {
    this.#store = options.store;
    this.#onPower = options.onPower;
    this.#settleMs = options.settleMs ?? SETTLE_MS;
    this.#now = options.now ?? Date.now;
    this.#store.setJudge((deviceId, status) => this.#judge(deviceId, status));
    this.#unsubscribe = this.#store.subscribe((event) => this.#onEvent(event));
  }

  configure(settings: ReadonlyMap<string, PowerSettings>): void {
    const affected = new Set([...this.#settings.keys(), ...settings.keys()]);
    this.#settings = settings;
    this.#fedBy = new Map();
    for (const [id, { poweredBy }] of settings) {
      for (const ref of poweredBy) {
        for (const key of [ref, ref.split('/')[0]!]) {
          const fed = this.#fedBy.get(key) ?? new Set();
          this.#fedBy.set(key, fed.add(id));
        }
      }
    }
    for (const [id, track] of this.#tracks) {
      const now = settings.get(id);
      if (now?.poweredBy.length) continue;
      clearTimeout(track.timer);
      this.#tracks.delete(id);
      if (track.toldOff) this.#onPower(id, { on: true, startupMs: 0 });
    }
    for (const id of affected) this.#store.refreshDevice(id);
  }

  close(): void {
    this.#unsubscribe();
    for (const track of this.#tracks.values()) clearTimeout(track.timer);
    this.#tracks.clear();
  }

  #onEvent(event: StoreEvent): void {
    if (this.#fedBy.size === 0) return;
    const affected = new Set<string>();
    const add = (key: string) => this.#fedBy.get(key)?.forEach((id) => affected.add(id));
    const entity = (id: string) => {
      const parts = parseEntityId(id);
      if (parts) add(`${parts.device}/${parts.entity}`);
    };
    switch (event.type) {
      case 'device-status':
        add(event.deviceId);
        break;
      case 'state':
        if (event.capability === 'power' || event.capability === 'switch') entity(event.entityId);
        break;
      case 'availability':
        Object.keys(event.changes).forEach(entity);
        break;
      case 'entities':
        event.upsert.forEach((s) => entity(s.definition.id));
        event.remove.forEach(entity);
        break;
    }
    for (const id of affected) this.#store.refreshDevice(id);
  }

  /** `status` is the device's last failure while it is trying again. */
  #judge(deviceId: string, status: DeviceStatus): DeviceHealth {
    const settings = this.#settings.get(deviceId);
    const connected = isConnectedStatus(status);
    const powered = settings && settings.poweredBy.length > 0;
    const track = powered ? this.#track(deviceId) : undefined;
    const supply = powered ? this.#supply(settings.poweredBy) : undefined;
    const startupMs = (settings?.startupSeconds ?? DEFAULT_STARTUP_SECONDS) * 1000;

    if (track && supply) {
      clearTimeout(track.timer);
      if (connected) track.lostAt = undefined;
      else if (track.wasOnline) track.lostAt = this.#now();
      track.wasOnline = connected;
      this.#notePower(deviceId, track, supply, startupMs);
    }

    if (status === 'disabled') return { condition: 'disabled' };
    if (connected) return { condition: 'online' };
    // Wrong settings are wrong with the power off too.
    if (status === 'bad_config') return { condition: 'problem' };

    const mayBeOff = settings?.mayBeOff === true && UNREACHABLE.includes(status);
    switch (supply?.state) {
      case 'off':
      case 'starting':
      case 'connecting':
        return health(supply.state, supply.reason);
      case 'maybe-off':
        if (UNREACHABLE.includes(status)) return health('maybe-off', supply.reason);
        break;
      case 'problem':
        if (mayBeOff) break;
        return {
          ...health('problem', supply.reason),
          ...(supply.behind ? { behind: supply.behind } : {}),
        };
      case 'on': {
        const now = this.#now();
        const startupLeft = track!.poweredSince! + startupMs - now;
        if (startupLeft > 0) {
          this.#judgeAgain(deviceId, track!, startupLeft);
          return health('starting', 'Starting up');
        }
        const settleLeft = (track!.lostAt ?? -Infinity) + this.#settleMs - now;
        if (settleLeft > 0) {
          this.#judgeAgain(deviceId, track!, settleLeft);
          return { condition: 'connecting' };
        }
      }
    }
    if (status === 'connecting') return { condition: 'connecting' };
    if (mayBeOff) return health('maybe-off', 'Off or unreachable');
    return { condition: 'problem' };
  }

  #track(deviceId: string): Track {
    const track = this.#tracks.get(deviceId) ?? {};
    this.#tracks.set(deviceId, track);
    return track;
  }

  #judgeAgain(deviceId: string, track: Track, ms: number): void {
    track.timer = setTimeout(() => this.#store.refreshDevice(deviceId), ms);
    track.timer.unref();
  }

  /** Remember since when it has power, and tell its process when that comes or goes. */
  #notePower(deviceId: string, track: Track, supply: Supply, startupMs: number): void {
    if (supply.state === 'on') {
      if (track.poweredSince !== undefined) return;
      track.poweredSince = this.#now();
      track.toldOff = false;
      this.#onPower(deviceId, { on: true, startupMs });
    } else if (['off', 'maybe-off', 'starting'].includes(supply.state)) {
      track.poweredSince = undefined;
      if (supply.state !== 'off' || track.toldOff) return;
      track.toldOff = true;
      this.#onPower(deviceId, { on: false });
    }
    // Otherwise nothing is known, so what was true before stands.
  }

  #supply(refs: string[]): Supply {
    const supplies = refs.map((ref) => this.#source(ref));
    for (const state of PRECEDENCE) {
      const found = supplies.find((s) => s.state === state);
      if (found) return found;
    }
    return { state: 'unknown' };
  }

  #source(ref: string): Supply {
    const [deviceId, key] = ref.split('/') as [string, string];
    const device = this.#store.deviceHealth(deviceId);
    const entity = this.#store.get(this.#store.entityId(deviceId, key));
    const name = entity?.definition.name;
    switch (device?.condition) {
      case undefined:
      case 'disabled':
        return { state: 'unknown' };
      case 'off':
      case 'maybe-off':
      case 'starting':
      case 'connecting':
        return { state: device.condition, reason: device.conditionReason };
      case 'problem':
        return {
          state: 'problem',
          reason: `What powers it can’t be reached${name ? `: ${name}` : ''}`,
          behind: device.behind ?? deviceId,
        };
    }
    if (!entity) return { state: 'unknown' };
    if (!entity.availability.online) {
      return { state: 'problem', reason: `What powers it can’t be reached: ${name}` };
    }
    const { power, switch: sw } = entity.state;
    const state = power?.state ?? (sw ? (sw.on ? 'on' : 'off') : 'unknown');
    if (state === 'on' || state === 'unknown') return { state };
    if (state === 'turning-on') return { state: 'starting', reason: 'Starting up' };
    return { state: 'off', reason: `Off: ${name}` };
  }
}

function health(condition: DeviceHealth['condition'], reason: string | undefined): DeviceHealth {
  return reason === undefined ? { condition } : { condition, conditionReason: reason };
}

/** The devices of a circle in what powers what, if there is one. */
export function powerLoop(poweredBy: ReadonlyMap<string, readonly string[]>): string[] | undefined {
  const done = new Set<string>();
  const visit = (id: string, path: string[]): string[] | undefined => {
    const at = path.indexOf(id);
    if (at >= 0) return path.slice(at);
    if (done.has(id)) return undefined;
    for (const ref of poweredBy.get(id) ?? []) {
      const loop = visit(ref.split('/')[0]!, [...path, id]);
      if (loop) return loop;
    }
    done.add(id);
    return undefined;
  };
  for (const id of poweredBy.keys()) {
    const loop = visit(id, []);
    if (loop) return loop;
  }
  return undefined;
}
