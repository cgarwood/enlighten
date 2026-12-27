/**
 * Keeps running driver processes in step with the stored device configuration:
 * starts enabled devices at boot, and applies every create, edit, enable/disable, removal and
 * import made through the admin API.
 */
import {
  validateConfig,
  validateConfigFields,
  validateSavedConfig,
  type ConfigField,
  type ConfigWithSecrets,
  type DeviceHealth,
  type DeviceConfig,
  type DeviceSecrets,
  type DeviceStatus,
  type SignInFinish,
  type SignInStart,
  slugify,
} from '@enlighten/core';
import { SYSTEM_DEVICE_ID } from '../automation/system-device.ts';
import type { CommandTarget } from '../commands/router.ts';
import {
  secretsWithValue,
  type ConfigExport,
  type ConfigStore,
  type DeviceRecord,
} from '../db/config-store.ts';
import type { Logger } from '../logger.ts';
import {
  PowerMonitor,
  powerLoop,
  type PowerHint,
  type PowerSettings,
} from '../state/power-monitor.ts';
import type { StateStore } from '../state/store.ts';
import { askConfigFields } from './config-fields.ts';
import { DeviceProcess, type DeviceProcessOptions } from './device-process.ts';
import type { DriverRegistry, RegisteredDriver } from './registry.ts';
import type { SignInReply, SignInTarget } from './sign-in.ts';

/** A device as the admin API shows it. Secret values are never included. */
export interface DeviceInfo extends DeviceHealth, PowerSettings {
  id: string;
  driverId: string;
  driverName: string;
  label: string;
  enabled: boolean;
  config: DeviceConfig;
  /** Which secret fields have a value, so the form can show "set" without the value. */
  secretsSet: string[];
  status: DeviceStatus;
  statusMessage?: string;
  entityCount: number;
  /** Its room and zone (ids), if it is in one. */
  room?: string;
  zone?: string;
}

/** A device that lacks passwords after an import, and which (by field id). */
export interface MissingSecrets {
  id: string;
  label: string;
  secrets: string[];
}

export interface DeviceInput {
  driverId: string;
  label: string;
  enabled?: boolean;
  config?: unknown;
  secrets?: unknown;
  power?: Partial<PowerSettings>;
}

export interface DevicePatch {
  label?: string;
  enabled?: boolean;
  /**
   * Only the settings given are changed; omitted ones keep their stored value, which the driver may
   * have changed since the admin's form was opened.
   */
  config?: Record<string, unknown>;
  secrets?: Record<string, string>;
  /** Changing what powers it doesn't restart it. */
  power?: Partial<PowerSettings>;
}

export class DeviceError extends Error {
  readonly statusCode: number;
  readonly fields: Record<string, string> | undefined;

  constructor(statusCode: number, message: string, fields?: Record<string, string>) {
    super(message);
    this.statusCode = statusCode;
    this.fields = fields;
  }
}

export interface DeviceManagerOptions {
  config: ConfigStore;
  state: StateStore;
  drivers: DriverRegistry;
  log: Logger;
  /** Extra options for every device process (tests shorten timeouts with this). */
  processOptions?: Partial<DeviceProcessOptions>;
}

export class DeviceManager implements SignInTarget {
  readonly #config: ConfigStore;
  readonly #state: StateStore;
  readonly #drivers: DriverRegistry;
  readonly #log: Logger;
  readonly #processOptions: Partial<DeviceProcessOptions>;
  readonly #running = new Map<string, DeviceProcess>();
  readonly #power: PowerMonitor;
  /** The last word on each device's power, for a process started later. */
  readonly #powerHints = new Map<string, PowerHint>();

  constructor(options: DeviceManagerOptions) {
    this.#config = options.config;
    this.#state = options.state;
    this.#drivers = options.drivers;
    this.#log = options.log;
    this.#processOptions = options.processOptions ?? {};
    this.#power = new PowerMonitor({
      store: this.#state,
      onPower: (id, hint) => {
        this.#powerHints.set(id, hint);
        this.#running.get(id)?.setPower(hint);
      },
    });
  }

  #configurePower(): void {
    this.#power.configure(new Map(this.#config.listDevices().map((d) => [d.id, d])));
  }

  /** Refuse power sources that don't exist or can't be, for the device `id` (new without one). */
  #checkPower(poweredBy: readonly string[], id?: string): void {
    const refuse = (message: string): never => {
      throw new DeviceError(400, message, { poweredBy: message });
    };
    for (const ref of poweredBy) {
      const [deviceId, key] = ref.split('/') as [string, string];
      if (deviceId === id) refuse('A device can’t power itself');
      if (!this.#config.getDevice(deviceId)) refuse(`No device "${deviceId}" to power it`);
      // An entity that isn't known now may be back when its device is.
      const entity = this.#state.get(this.#state.entityId(deviceId, key));
      const capabilities = entity?.definition.capabilities;
      if (capabilities && !('power' in capabilities) && !('switch' in capabilities)) {
        refuse(`"${entity.definition.name}" can’t be on or off`);
      }
    }
    if (id === undefined) return;
    const sources = new Map(this.#config.listDevices().map((d) => [d.id, d.poweredBy]));
    const loop = powerLoop(sources.set(id, [...poweredBy]));
    if (loop) {
      const names = loop.map((d) => this.#config.getDevice(d)?.label ?? d);
      refuse(`These would power each other: ${names.join(', ')}`);
    }
  }

  /** Labels of the devices this one powers. */
  poweredFrom(id: string): string[] {
    return this.#config
      .listDevices()
      .filter((d) => d.poweredBy.some((ref) => ref.startsWith(`${id}/`)))
      .map((d) => d.label);
  }

  /** Start every enabled device that isn't running. */
  startAll(): void {
    this.#configurePower();
    for (const device of this.#config.listDevices()) {
      if (this.#running.has(device.id)) continue;
      if (device.enabled) this.#start(device);
      else this.#state.setDeviceStatus(device.id, 'disabled');
    }
  }

  /** A driver was installed while running: start the devices that were waiting for it. */
  driverInstalled(driverId: string): void {
    for (const device of this.#config.listDevices()) {
      if (device.driverId === driverId && device.enabled && !this.#running.has(device.id)) {
        this.#start(device);
      }
    }
  }

  async stopAll(): Promise<void> {
    this.#power.close();
    await Promise.all([...this.#running.values()].map((p) => p.stop()));
    this.#running.clear();
  }

  /** The process that carries commands to a device, if it is running. */
  targetFor = (deviceId: string): CommandTarget | undefined => this.#running.get(deviceId);

  /** Start signing a device in to its online account (see sign-in.ts). */
  beginSignIn(id: string, start: SignInStart): Promise<SignInReply> {
    const process = this.#signInProcess(id);
    return 'error' in process ? Promise.resolve(process) : process.beginSignIn(start);
  }

  finishSignIn(id: string, finish: SignInFinish): Promise<SignInReply> {
    const process = this.#signInProcess(id);
    return 'error' in process ? Promise.resolve(process) : process.finishSignIn(finish);
  }

  #signInProcess(id: string):
    | DeviceProcess
    | {
        ok: false;
        error: { code: 'unsupported' | 'unavailable' | 'unknown_entity'; message: string };
      } {
    const device = this.#config.getDevice(id);
    if (!device)
      return { ok: false, error: { code: 'unknown_entity', message: `No device "${id}"` } };
    if (!this.#drivers.get(device.driverId)?.manifest.signIn) {
      return { ok: false, error: { code: 'unsupported', message: 'This device has no sign-in' } };
    }
    const process = this.#running.get(id);
    if (!process) {
      return { ok: false, error: { code: 'unavailable', message: 'Turn the device on first' } };
    }
    return process;
  }

  list(): DeviceInfo[] {
    return this.#config.listDevices().map((d) => this.#info(d));
  }

  get(id: string): DeviceInfo | undefined {
    const device = this.#config.getDevice(id);
    return device && this.#info(device);
  }

  /** The settings form for a new device with this driver. */
  async driverConfigFields(driverId: string): Promise<ConfigField[]> {
    const driver = this.#drivers.get(driverId);
    if (!driver) throw new DeviceError(404, `No driver "${driverId}"`);
    return this.#configFields(driver);
  }

  /** The settings form of a device. */
  async deviceConfigFields(id: string): Promise<ConfigField[]> {
    const device = this.#config.getDevice(id);
    if (!device) throw new DeviceError(404, `No device "${id}"`);
    const driver = this.#drivers.get(device.driverId);
    if (!driver) throw new DeviceError(400, `Driver "${device.driverId}" is not installed`);
    return this.#configFields(driver, id);
  }

  /** From the manifest, or else from the driver: the device's own if it runs, or a fresh one. */
  async #configFields(driver: RegisteredDriver, deviceId?: string): Promise<ConfigField[]> {
    if (!driver.manifest.dynamicConfig) return driver.manifest.configFields;
    const running = deviceId === undefined ? undefined : this.#running.get(deviceId);
    let outcome = await running?.configFields();
    if (!outcome?.ok) {
      outcome = await askConfigFields({
        driverEntry: driver.entry,
        log: this.#log.child({ driver: driver.manifest.id }),
      });
    }
    const checked = outcome.ok
      ? validateConfigFields(outcome.fields)
      : { ok: false as const, error: outcome.error.message };
    if (checked.ok) return checked.value;
    this.#log.warn(`No settings form from driver ${driver.manifest.id}: ${checked.error}`);
    throw new DeviceError(502, `The driver could not say what its settings are: ${checked.error}`);
  }

  async create(input: DeviceInput): Promise<DeviceInfo> {
    const driver = this.#drivers.get(input.driverId);
    if (!driver) throw new DeviceError(400, `Unknown driver "${input.driverId}"`);
    const fields = await this.#configFields(driver);
    const checked = validateConfig(fields, input.config ?? {}, input.secrets ?? {});
    if (!checked.ok) throw new DeviceError(400, 'The configuration is not valid', checked.errors);

    this.#checkPower(input.power?.poweredBy ?? []);

    const label = input.label.trim();
    if (label) this.#checkName(label);
    const device = this.#config.createDevice({
      driverId: driver.manifest.id,
      label: label || this.#freeName(driver.manifest.name),
      enabled: input.enabled ?? true,
      config: checked.value.config,
      secrets: checked.value.secrets,
      ...(input.power ? { power: input.power } : {}),
    });
    this.#configurePower();
    this.#log.info(`Added device ${device.id} (${device.label}, ${device.driverId})`);
    if (device.enabled) this.#start(device);
    else this.#state.setDeviceStatus(device.id, 'disabled');
    return this.#info(device);
  }

  async update(id: string, patch: DevicePatch): Promise<DeviceInfo> {
    // First, as it can take a moment: everything below must see the device as it is now.
    const fields =
      patch.config === undefined && patch.secrets === undefined
        ? undefined
        : await this.deviceConfigFields(id);
    const device = this.#config.getDevice(id);
    if (!device) throw new DeviceError(404, `No device "${id}"`);
    const label = patch.label?.trim() || device.label;
    if (slugify(label) !== slugify(device.label)) this.#checkName(label, id);

    if (patch.power?.poweredBy) this.#checkPower(patch.power.poweredBy, id);

    let config = device.config;
    let secrets: DeviceSecrets | undefined;
    if (fields) {
      const mergedSecrets = { ...this.#config.getSecrets(id), ...patch.secrets };
      const checked = validateConfig(fields, { ...device.config, ...patch.config }, mergedSecrets);
      if (!checked.ok) throw new DeviceError(400, 'The configuration is not valid', checked.errors);
      config = checked.value.config;
      secrets = checked.value.secrets;
    }

    const enabled = patch.enabled ?? device.enabled;
    const updated = this.#config.updateDevice(id, {
      label,
      enabled,
      config,
      ...patch.power,
      ...(secrets ? { secrets } : {}),
    })!;
    if (patch.power) this.#configurePower();

    const configChanged = secrets !== undefined;
    if (device.enabled && !enabled) {
      await this.#stop(id);
      this.#state.setDeviceStatus(id, 'disabled');
    } else if (!device.enabled && enabled) {
      this.#start(updated);
    } else if (enabled && configChanged) {
      const process = this.#running.get(id);
      if (process) process.updateConfig(updated.config, this.#config.getSecrets(id));
      else this.#start(updated);
    }
    return this.#info(updated);
  }

  async remove(id: string): Promise<void> {
    if (!this.#config.getDevice(id)) throw new DeviceError(404, `No device "${id}"`);
    await this.#stop(id);
    this.#config.deleteDevice(id);
    this.#configurePower();
    this.#powerHints.delete(id);
    this.#log.info(`Removed device ${id}`);
  }

  /**
   * Replace all devices with those in an export, then start them. Everything that can be checked
   * is checked before any device is stopped. Returns the devices that still need a password.
   */
  async importConfig(
    data: ConfigExport,
    options: { restoreSettings: boolean },
  ): Promise<MissingSecrets[]> {
    const unknown = data.devices
      .filter((d) => !this.#drivers.get(d.driverId))
      .map((d) => d.driverId);
    if (unknown.length > 0) {
      throw new DeviceError(
        400,
        `The export uses drivers this server lacks: ${[...new Set(unknown)].join(', ')}`,
      );
    }
    this.#checkImportedDevices(data);
    if (options.restoreSettings) {
      const current = this.#config.getSettings();
      if (current.site.id !== data.settings.site.id || current.room.id !== data.settings.room.id) {
        throw new DeviceError(
          400,
          'Restoring settings from another site or room would change every entity id. Import without restoring settings instead.',
        );
      }
    }
    try {
      for (const device of this.#config.listDevices()) await this.#stop(device.id);
      this.#config.importConfig(data, options);
    } finally {
      // After a failure too: the devices from before are still stored then.
      this.startAll();
    }
    return this.#missingSecrets(data);
  }

  /** Refuse an export with devices that couldn't be stored or have settings that can't work. */
  #checkImportedDevices(data: ConfigExport): void {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const device of data.devices) {
      if (seen.has(device.id)) problems.push(`two devices have the id "${device.id}"`);
      seen.add(device.id);

      // A dynamic form comes from the driver, which has to run for it; it checks its own settings.
      const manifest = this.#drivers.get(device.driverId)!.manifest;
      if (manifest.dynamicConfig) continue;
      // A missing password is no reason to refuse: the admin can enter it afterwards.
      const fields = manifest.configFields.filter((f) => f.type !== 'secret-text');
      const checked = validateConfig(fields, device.config);
      if (checked.ok) continue;
      for (const [field, error] of Object.entries(checked.errors)) {
        problems.push(`${device.label || device.id}: "${field}" ${error}`);
      }
    }
    for (const device of data.devices) {
      for (const ref of device.poweredBy ?? []) {
        if (seen.has(ref.split('/')[0]!)) continue;
        problems.push(
          `device "${device.label || device.id}" is powered by "${ref}", not in the file`,
        );
      }
    }
    const loop = powerLoop(new Map(data.devices.map((d) => [d.id, d.poweredBy ?? []])));
    if (loop) problems.push(`these devices power each other: ${loop.join(', ')}`);
    const roomIds = new Set<string>();
    const roomNames = new Set<string>();
    for (const room of data.rooms ?? []) {
      if (roomIds.has(room.id)) problems.push(`two rooms have the id "${room.id}"`);
      if (roomNames.has(room.name.toLowerCase())) problems.push(`two rooms are "${room.name}"`);
      roomIds.add(room.id);
      roomNames.add(room.name.toLowerCase());
    }
    const zoneIds = new Set<string>();
    const zoneNames = new Set<string>();
    for (const zone of data.zones ?? []) {
      const name = `${zone.room ?? ''}/${zone.name.toLowerCase()}`;
      if (zoneIds.has(zone.id)) problems.push(`two zones have the id "${zone.id}"`);
      if (zoneNames.has(name)) problems.push(`two zones of one room are "${zone.name}"`);
      if (data.rooms && (!zone.room || !roomIds.has(zone.room))) {
        problems.push(`zone "${zone.name}" is in no room in the file`);
      }
      zoneIds.add(zone.id);
      zoneNames.add(name);
    }
    const placed = (
      what: string,
      place: { room?: string | undefined; zone?: string | undefined },
    ) => {
      if (place.room && data.rooms && !roomIds.has(place.room)) {
        problems.push(`${what} is in room "${place.room}", which isn't in the file`);
      }
      if (place.zone && !zoneIds.has(place.zone)) {
        problems.push(`${what} is in zone "${place.zone}", which isn't in the file`);
      }
    };
    for (const device of data.devices) placed(`device "${device.label || device.id}"`, device);
    const labelled = new Set<string>();
    for (const entity of data.entities ?? []) {
      const id = `${entity.device}/${entity.key}`;
      if (labelled.has(id)) problems.push(`entity "${id}" is named twice`);
      labelled.add(id);
      if (!seen.has(entity.device)) problems.push(`entity "${id}" is on no device in the file`);
      placed(`entity "${id}"`, entity);
    }
    if (problems.length > 0) {
      throw new DeviceError(400, `The export can't be used: ${problems.join('; ')}`);
    }
  }

  /** Secrets that had a value where the export was made, or that the driver requires. */
  #missingSecrets(data: ConfigExport): MissingSecrets[] {
    return data.devices.flatMap(({ id, driverId, label, secretsSet = [] }) => {
      const required = this.#drivers
        .get(driverId)!
        .manifest.configFields.filter((f) => f.type === 'secret-text' && (f.minLength ?? 0) > 0)
        .map((f) => f.id);
      const stored = secretsWithValue(this.#config.getSecrets(id));
      const secrets = [...new Set([...secretsSet, ...required])].filter((s) => !stored.includes(s));
      return secrets.length > 0 ? [{ id, label, secrets }] : [];
    });
  }

  /**
   * Whether another device goes by this name. Dashboards and automations name devices by their
   * label, and wouldn't know which of the two is meant.
   */
  #nameTaken(label: string, exceptId?: string): boolean {
    const name = slugify(label);
    // Labels without any Latin letters or digits all look alike; those need the device's id.
    if (name === slugify('')) return false;
    if (name === SYSTEM_DEVICE_ID) return true;
    return this.#config.listDevices().some((d) => d.id !== exceptId && slugify(d.label) === name);
  }

  #checkName(label: string, exceptId?: string): void {
    if (!this.#nameTaken(label, exceptId)) return;
    throw new DeviceError(400, 'That name is taken', {
      label: 'Another device already has this name, or one that differs only in punctuation',
    });
  }

  /** `name`, or "name 2", "name 3"… when that is taken. */
  #freeName(name: string): string {
    let free = name;
    for (let n = 2; this.#nameTaken(free); n++) free = `${name} ${n}`;
    return free;
  }

  #start(device: DeviceRecord): void {
    const driver = this.#drivers.get(device.driverId);
    if (!driver) {
      this.#state.setDeviceStatus(
        device.id,
        'bad_config',
        `Driver "${device.driverId}" is not installed`,
      );
      return;
    }
    const process: DeviceProcess = new DeviceProcess({
      deviceId: device.id,
      driverEntry: driver.entry,
      config: device.config,
      secrets: this.#config.getSecrets(device.id),
      store: this.#state,
      log: this.#log.child({ device: device.id, driver: device.driverId }),
      onSaveConfig: (saved) =>
        this.#running.get(device.id) === process ? this.#saveConfig(device.id, saved) : undefined,
      ...this.#processOptions,
    });
    this.#running.set(device.id, process);
    this.#state.setDeviceStatus(device.id, 'connecting');
    process.start();
    const hint = this.#powerHints.get(device.id);
    if (hint?.on === false) process.setPower(hint);
  }

  /** Settings a driver changed by itself. */
  #saveConfig(id: string, saved: unknown): ConfigWithSecrets | undefined {
    const checked = validateSavedConfig(saved);
    if (!checked.ok) {
      this.#log.warn(`Device ${id} gave settings to save that can't be used: ${checked.error}`);
      return undefined;
    }
    const device = this.#config.getDevice(id);
    if (!device) return undefined;
    const config = { ...device.config, ...checked.value.config };
    const secrets = { ...this.#config.getSecrets(id), ...checked.value.secrets };
    this.#config.updateDevice(id, { config, secrets });
    // The names only: a value may be a password.
    const names = [...Object.keys(checked.value.config), ...Object.keys(checked.value.secrets)];
    this.#log.info(`Device ${id} changed its own settings: ${names.join(', ')}`);
    return { config, secrets };
  }

  async #stop(id: string): Promise<void> {
    const process = this.#running.get(id);
    this.#running.delete(id);
    await process?.stop();
    this.#state.removeDevice(id);
  }

  #info(device: DeviceRecord): DeviceInfo {
    const driver = this.#drivers.get(device.driverId);
    const status = this.#state.deviceStatus(device.id);
    return {
      id: device.id,
      driverId: device.driverId,
      driverName: driver?.manifest.name ?? device.driverId,
      label: device.label,
      enabled: device.enabled,
      config: device.config,
      secretsSet: secretsWithValue(this.#config.getSecrets(device.id)),
      status: status?.status ?? (device.enabled ? 'connecting' : 'disabled'),
      ...(this.#state.deviceHealth(device.id) ?? {
        condition: device.enabled ? 'connecting' : 'disabled',
      }),
      poweredBy: device.poweredBy,
      startupSeconds: device.startupSeconds,
      mayBeOff: device.mayBeOff,
      ...(status?.message === undefined ? {} : { statusMessage: status.message }),
      entityCount: this.#state.snapshot('*').filter((s) => s.definition.deviceId === device.id)
        .length,
      ...(device.roomId ? { room: device.roomId } : {}),
      ...(device.zoneId ? { zone: device.zoneId } : {}),
    };
  }
}
