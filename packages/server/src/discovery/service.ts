/**
 * Offers an admin the devices found on the network. It knows which of them are set up already,
 * remembers their ids, and notices when one that can't be reached turns up at another address. It
 * never adds or changes a device by itself.
 */
import { EventEmitter } from 'node:events';
import type {
  DeviceConfig,
  DeviceStatus,
  DiscoveredDevice,
  DiscoveryStatus,
  MovedDevice,
} from '@enlighten/core';
import type { DriverRegistry } from '../drivers/registry.ts';
import type { Logger } from '../logger.ts';
import { hostOf, lookForAll, matchDriver, type Match } from './match.ts';
import { discoveryProcess, type DiscoverySource, type SourceEvents } from './process.ts';
import type { DiscoveryReport, Sighting } from './sighting.ts';

const ENABLED_KEY = 'discovery-enabled';
const IGNORED_KEY = 'discovery-ignored';
/** The announced id of each device that has been recognised, by device id. */
const IDS_KEY = 'discovery-ids';
/** How often devices are compared with what was heard, for changes nothing else tells of. */
const REVIEW_MS = 60_000;
/** Changes that come together are told once. */
const SETTLE_MS = 300;

/** A device as this needs it (see DeviceManager.list). */
interface KnownDevice {
  id: string;
  driverId: string;
  label: string;
  enabled: boolean;
  config: DeviceConfig;
  status: DeviceStatus;
}

export interface DiscoveryServiceOptions {
  drivers: DriverRegistry;
  devices: () => KnownDevice[];
  getValue: (key: string) => unknown;
  setValue: (key: string, value: unknown) => void;
  log: Logger;
  /** False: never listens, whatever the setting says. */
  available: boolean;
  /** For tests, instead of a process that uses the network. */
  source?: (events: SourceEvents) => DiscoverySource;
}

interface Found extends DiscoveredDevice {
  sighting: Sighting;
  matches: Match[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export class DiscoveryService extends EventEmitter<{ changed: [] }> {
  readonly #options: DiscoveryServiceOptions;
  readonly #sightings = new Map<string, Sighting>();
  readonly #problems = new Map<string, string>();
  #source: DiscoverySource | undefined;
  #review: NodeJS.Timeout | undefined;
  #settle: NodeJS.Timeout | undefined;
  /** What pages were last told of, as JSON. */
  #told = '';

  constructor(options: DiscoveryServiceOptions) {
    super();
    this.#options = options;
  }

  get enabled(): boolean {
    return this.#options.available && this.#options.getValue(ENABLED_KEY) !== false;
  }

  /** Start listening, unless it is turned off. */
  start(): void {
    if (!this.enabled || this.#source) return;
    const events: SourceEvents = {
      report: (report) => this.#receive(report),
      started: () => this.#lookFor(),
    };
    this.#source = this.#options.source?.(events) ?? discoveryProcess(events, this.#options.log);
    this.#review = setInterval(() => this.#changed(), REVIEW_MS);
    this.#review.unref();
  }

  stop(): void {
    this.#source?.stop();
    this.#source = undefined;
    clearInterval(this.#review);
    clearTimeout(this.#settle);
    this.#settle = undefined;
    this.#sightings.clear();
    this.#problems.clear();
  }

  setEnabled(enabled: boolean): void {
    this.#options.setValue(ENABLED_KEY, enabled);
    if (enabled) this.start();
    else this.stop();
    this.#changed();
  }

  /** Ask the network now rather than at the next round. */
  search(): void {
    this.#source?.send({ t: 'search' });
  }

  /** Drivers were installed or removed. */
  driversChanged(): void {
    this.#lookFor();
    this.#changed();
  }

  /** Don't offer a device any more. False if there is no such device. */
  ignore(key: string): boolean {
    const found = this.#found().find((f) => f.key === key);
    if (!found) return false;
    this.#options.setValue(IGNORED_KEY, [...this.#ignored(), { key, name: found.name }]);
    this.#changed();
    return true;
  }

  unignore(key: string): void {
    this.#options.setValue(
      IGNORED_KEY,
      this.#ignored().filter((i) => i.key !== key),
    );
    this.#changed();
  }

  status(): DiscoveryStatus {
    const problem = [...this.#problems.values()].join('; ');
    const found = this.#found();
    this.#remember(found);
    const ignored = this.#ignored();
    const hidden = new Set(ignored.map((i) => i.key));
    return {
      available: this.#options.available,
      enabled: this.enabled,
      ...(problem ? { problem } : {}),
      found: this.#unknown(found)
        .filter((f) => !hidden.has(f.key))
        .map(({ key, name, address, options }) => ({ key, name, address, options })),
      moved: this.#moved(found),
      ignored,
    };
  }

  #lookFor(): void {
    const manifests = this.#options.drivers.list().map((d) => d.manifest);
    this.#source?.send({ t: 'look-for', lookFor: lookForAll(manifests) });
  }

  #receive(report: DiscoveryReport): void {
    switch (report.t) {
      case 'seen':
        this.#sightings.set(report.sighting.key, report.sighting);
        break;
      case 'gone':
        this.#sightings.delete(report.key);
        break;
      case 'problem':
        if (report.message === this.#problems.get(report.source)) return;
        if (report.message) {
          this.#problems.set(report.source, report.message);
          this.#options.log.warn(`Discovery over ${report.source}: ${report.message}`);
        } else this.#problems.delete(report.source);
        break;
    }
    this.#settle ??= setTimeout(() => this.#changed(), SETTLE_MS);
    this.#settle.unref();
  }

  #changed(): void {
    clearTimeout(this.#settle);
    this.#settle = undefined;
    const now = JSON.stringify(this.status());
    if (now === this.#told) return;
    this.#told = now;
    this.emit('changed');
  }

  /** What was heard and a driver can control, one entry per device. */
  #found(): Found[] {
    const manifests = this.#options.drivers.list().map((d) => d.manifest);
    const found = new Map<string, Found>();
    for (const sighting of this.#sightings.values()) {
      const matches = manifests.flatMap((m) => matchDriver(m, sighting) ?? []);
      const first = matches[0];
      if (!first) continue;
      const key = first.id ? `${first.driverId}:${first.id}` : `${sighting.source}:${sighting.key}`;
      // A device can announce itself in more ways than one.
      if (found.has(key)) continue;
      found.set(key, {
        key,
        name: first.name,
        address: sighting.addresses[0]!,
        options: matches.map(({ driverId, driverName, config }) => ({
          driverId,
          driverName,
          config,
        })),
        sighting,
        matches,
      });
    }
    // As the page shows them: by what they are, then by their own names.
    const title = (f: Found) => f.options[0]!.driverName;
    return [...found.values()].sort(
      (a, b) => title(a).localeCompare(title(b)) || a.name.localeCompare(b.name),
    );
  }

  /** Whether a device's settings point at what was heard. */
  #pointsAt(device: KnownDevice, { sighting, matches }: Found): boolean {
    const hosts = new Set([...sighting.addresses, hostOf(sighting.host)]);
    for (const match of matches) {
      if (match.driverId !== device.driverId) continue;
      // Such as Home Assistant's own idea of its URL.
      for (const value of Object.values(match.config)) {
        if (typeof value === 'string') hosts.add(hostOf(value));
      }
    }
    hosts.delete('');
    return Object.values(device.config).some((v) => typeof v === 'string' && hosts.has(hostOf(v)));
  }

  #matchFor(device: KnownDevice, found: Found): Match | undefined {
    return found.matches.find((m) => m.driverId === device.driverId);
  }

  /** Those no device is set up for. */
  #unknown(found: Found[]): Found[] {
    const ids = this.#ids();
    const devices = this.#options.devices();
    return found.filter(
      (f) =>
        !devices.some((device) => {
          const match = this.#matchFor(device, f);
          if (!match) return false;
          const id = ids[device.id];
          if (id && id === match.id) return true;
          // Another one now has the address of a device that can't be reached: that one is new.
          if (id && match.id && device.status !== 'ok') return false;
          return this.#pointsAt(device, f);
        }),
    );
  }

  /** Devices that can't be reached, whose id was heard from another address. */
  #moved(found: Found[]): MovedDevice[] {
    const ids = this.#ids();
    return this.#options.devices().flatMap((device): MovedDevice[] => {
      const id = ids[device.id];
      if (!id || !device.enabled || ['ok', 'unknown_warning'].includes(device.status)) return [];
      for (const f of found) {
        const match = this.#matchFor(device, f);
        if (match?.id !== id || this.#pointsAt(device, f)) continue;
        const { id: deviceId, label } = device;
        return [{ deviceId, label, address: f.address, config: match.config }];
      }
      return [];
    });
  }

  /** Remember the ids of devices that work and are at the address of something heard. */
  #remember(found: Found[]): void {
    const before = this.#ids();
    const devices = this.#options.devices();
    const ids: Record<string, string> = {};
    for (const device of devices) {
      const known = before[device.id];
      if (known) ids[device.id] = known;
      // Something else may have the address of a device that doesn't answer. One that does may
      // have been replaced by another of its kind.
      if (device.status !== 'ok') continue;
      const there = found
        .filter((f) => this.#pointsAt(device, f))
        .flatMap((f) => this.#matchFor(device, f)?.id ?? []);
      if (there[0] && !(known && there.includes(known))) ids[device.id] = there[0];
    }
    if (JSON.stringify(ids) !== JSON.stringify(before)) this.#options.setValue(IDS_KEY, ids);
  }

  #ids(): Record<string, string> {
    const stored = this.#options.getValue(IDS_KEY);
    return isRecord(stored) ? (stored as Record<string, string>) : {};
  }

  #ignored(): { key: string; name: string }[] {
    const stored = this.#options.getValue(IGNORED_KEY);
    return Array.isArray(stored) ? (stored as { key: string; name: string }[]) : [];
  }
}
