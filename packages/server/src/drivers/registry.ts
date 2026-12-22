/**
 * The drivers this server can run. The server imports only each driver's manifest (plain
 * data); the driver code itself is loaded only inside its child process.
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { DriverManifest } from '@enlighten/core';
import { manifest as artnet } from '@enlighten/driver-artnet/manifest';
import { manifest as atem } from '@enlighten/driver-atem/manifest';
import { manifest as companion } from '@enlighten/driver-companion/manifest';
import { manifest as dlive } from '@enlighten/driver-dlive/manifest';
import { manifest as homeassistant } from '@enlighten/driver-homeassistant/manifest';
import { manifest as http } from '@enlighten/driver-http/manifest';
import { manifest as midi } from '@enlighten/driver-midi/manifest';
import { manifest as onyx } from '@enlighten/driver-onyx/manifest';
import { manifest as propresenter } from '@enlighten/driver-propresenter/manifest';
import { manifest as rosstalk } from '@enlighten/driver-rosstalk/manifest';
import { manifest as roku } from '@enlighten/driver-roku/manifest';
import { manifest as shelly } from '@enlighten/driver-shelly/manifest';
import { manifest as simulator } from '@enlighten/driver-simulator/manifest';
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

  get(id: string): RegisteredDriver | undefined {
    return this.#drivers.get(id);
  }

  list(): RegisteredDriver[] {
    return [...this.#drivers.values()];
  }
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
    { manifest: roku, entry: entryOf('@enlighten/driver-roku') },
    { manifest: companion, entry: entryOf('@enlighten/driver-companion') },
    { manifest: shelly, entry: entryOf('@enlighten/driver-shelly') },
  ]);
}
