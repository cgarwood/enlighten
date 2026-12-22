/** The installed Companion modules, as an admin manages them: listing, installing and removing. */
import { createWriteStream, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { InstalledModule } from '@enlighten/core';
import {
  driverManifest,
  installedModules,
  type CompanionModule,
} from '@enlighten/driver-companion-module/manifest';
import type { Logger } from '../logger.ts';
import { DeviceError, type DeviceManager } from './device-manager.ts';
import { installModule } from './install-module.ts';
import { moduleDriver, type DriverRegistry } from './registry.ts';

/** The largest package taken. Most modules are well under 10 MB. */
const MAX_PACKAGE_BYTES = 200 * 1024 * 1024;

export interface ModuleManagerOptions {
  folder: string;
  drivers: DriverRegistry;
  devices: DeviceManager;
  log: Logger;
  maxPackageBytes?: number;
}

export class ModuleManager {
  readonly #options: ModuleManagerOptions;

  constructor(options: ModuleManagerOptions) {
    this.#options = options;
  }

  list(): { modules: InstalledModule[]; problems: string[] } {
    const { modules, problems } = installedModules(this.#options.folder);
    return { modules: modules.map((m) => this.#info(m)), problems };
  }

  /** Install the package in a stream. Its driver can be used at once. */
  async install(body: Readable): Promise<InstalledModule> {
    const { folder, drivers, devices, log, maxPackageBytes = MAX_PACKAGE_BYTES } = this.#options;
    mkdirSync(folder, { recursive: true });
    const upload = mkdtempSync(path.join(folder, '.upload-'));
    try {
      const file = path.join(upload, 'module.tgz');
      let size = 0;
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length;
          if (size > maxPackageBytes) done(new DeviceError(413, 'The file is too large'));
          else done(null, chunk);
        },
      });
      await pipeline(body, limit, createWriteStream(file));
      const module = await installModule(file, folder).catch((error: Error) => {
        throw new DeviceError(400, error.message);
      });
      const driver = moduleDriver(module);
      drivers.add(driver);
      log.info(`Installed Companion module ${module.id} ${module.version}`);
      devices.driverInstalled(driver.manifest.id);
      return this.#info(module);
    } finally {
      rmSync(upload, { recursive: true, force: true });
    }
  }

  /** Remove a module no device uses. */
  remove(id: string): void {
    const { folder, drivers, log } = this.#options;
    const module = installedModules(folder).modules.find((m) => m.id === id);
    if (!module) throw new DeviceError(404, `No module "${id}" is installed`);
    const { devices, driverId } = this.#info(module);
    if (devices.length > 0) {
      throw new DeviceError(409, `Used by ${devices.join(', ')}. Remove that first`);
    }
    // Out of the way in one step, so that a half-deleted module can't be left behind.
    const trash = mkdtempSync(path.join(path.dirname(module.dir), '.removed-'));
    try {
      renameSync(module.dir, path.join(trash, 'module'));
    } catch (error) {
      rmSync(trash, { recursive: true, force: true });
      log.warn(`Could not remove Companion module ${id}: ${String(error)}`);
      throw new DeviceError(409, 'Its files are in use just now. Try again in a moment');
    }
    drivers.remove(driverId);
    log.info(`Removed Companion module ${id}`);
    rmSync(trash, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }

  #info(module: CompanionModule): InstalledModule {
    const { id: driverId } = driverManifest(module);
    const known = this.#options.drivers.get(driverId);
    return {
      id: module.id,
      name: module.name,
      version: module.version,
      apiVersion: module.apiVersion,
      driverId,
      devices: this.#options.devices
        .list()
        .filter((d) => d.driverId === driverId)
        .map((d) => d.label),
      needsRestart: known?.manifest.version !== module.version,
    };
  }
}
