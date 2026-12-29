/**
 * The drivers this server can run. The server imports only each driver's manifest (plain
 * data); the driver code itself is loaded only inside its child process.
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { DriverManifest } from '@enlighten/core';
import {
  driverManifest,
  installedModules,
  type CompanionModule,
} from '@enlighten/driver-companion-module/manifest';
import { manifest as artnet } from '@enlighten/driver-artnet/manifest';
import { manifest as atem } from '@enlighten/driver-atem/manifest';
import { manifest as companion } from '@enlighten/driver-companion/manifest';
import { manifest as dlive } from '@enlighten/driver-dlive/manifest';
import { manifest as homeassistant } from '@enlighten/driver-homeassistant/manifest';
import { manifest as http } from '@enlighten/driver-http/manifest';
import { manifest as midi } from '@enlighten/driver-midi/manifest';
import { manifest as onyx } from '@enlighten/driver-onyx/manifest';
import { manifest as planningCenter } from '@enlighten/driver-planning-center/manifest';
import { manifest as propresenter } from '@enlighten/driver-propresenter/manifest';
import { manifest as rosstalk } from '@enlighten/driver-rosstalk/manifest';
import { manifest as roku } from '@enlighten/driver-roku/manifest';
import { manifest as shelly } from '@enlighten/driver-shelly/manifest';
import { manifest as shure } from '@enlighten/driver-shure/manifest';
import { manifest as simulator } from '@enlighten/driver-simulator/manifest';
import { manifest as spotify } from '@enlighten/driver-spotify/manifest';
import { manifest as videoCapture } from '@enlighten/driver-video-capture/manifest';
import { manifest as videohub } from '@enlighten/driver-videohub/manifest';
import { manifest as wakeOnLan } from '@enlighten/driver-wake-on-lan/manifest';

export interface RegisteredDriver {
  manifest: DriverManifest;
  /** URL of the module whose default export is the driver. */
  entry: string;
}

const require = createRequire(import.meta.url);
const entryOf = (pkg: string) => pathToFileURL(require.resolve(pkg)).href;

export class DriverRegistry {
  readonly #drivers = new Map<string, RegisteredDriver>();

  constructor(drivers: RegisteredDriver[]) {
    for (const driver of drivers) this.#drivers.set(driver.manifest.id, driver);
  }

  /** Add a driver, or replace the one with the same id. */
  add(driver: RegisteredDriver): void {
    this.#drivers.set(driver.manifest.id, driver);
  }

  remove(id: string): void {
    this.#drivers.delete(id);
  }

  get(id: string): RegisteredDriver | undefined {
    return this.#drivers.get(id);
  }

  list(): RegisteredDriver[] {
    return [...this.#drivers.values()];
  }
}

/** An installed module as a driver. Its folder travels in the URL the driver is loaded by. */
export function moduleDriver(module: CompanionModule): RegisteredDriver {
  const entry = entryOf('@enlighten/driver-companion-module');
  return {
    manifest: driverManifest(module),
    entry: `${entry}?module=${encodeURIComponent(module.dir)}`,
  };
}

/**
 * A driver for each Companion module installed in a folder, and what is wrong with those that
 * can't be used.
 */
export function moduleDrivers(folder: string): { drivers: RegisteredDriver[]; problems: string[] } {
  const { modules, problems } = installedModules(folder);
  return { drivers: modules.map(moduleDriver), problems };
}

export function builtInDrivers(): DriverRegistry {
  return new DriverRegistry([
    { manifest: simulator, entry: entryOf('@enlighten/driver-simulator') },
    { manifest: videohub, entry: entryOf('@enlighten/driver-videohub') },
    { manifest: atem, entry: entryOf('@enlighten/driver-atem') },
    { manifest: propresenter, entry: entryOf('@enlighten/driver-propresenter') },
    { manifest: dlive, entry: entryOf('@enlighten/driver-dlive') },
    { manifest: homeassistant, entry: entryOf('@enlighten/driver-homeassistant') },
    { manifest: onyx, entry: entryOf('@enlighten/driver-onyx') },
    { manifest: wakeOnLan, entry: entryOf('@enlighten/driver-wake-on-lan') },
    { manifest: http, entry: entryOf('@enlighten/driver-http') },
    { manifest: midi, entry: entryOf('@enlighten/driver-midi') },
    { manifest: artnet, entry: entryOf('@enlighten/driver-artnet') },
    { manifest: rosstalk, entry: entryOf('@enlighten/driver-rosstalk') },
    { manifest: spotify, entry: entryOf('@enlighten/driver-spotify') },
    { manifest: roku, entry: entryOf('@enlighten/driver-roku') },
    { manifest: companion, entry: entryOf('@enlighten/driver-companion') },
    { manifest: shelly, entry: entryOf('@enlighten/driver-shelly') },
    { manifest: shure, entry: entryOf('@enlighten/driver-shure') },
    { manifest: planningCenter, entry: entryOf('@enlighten/driver-planning-center') },
    { manifest: videoCapture, entry: entryOf('@enlighten/driver-video-capture') },
  ]);
}
