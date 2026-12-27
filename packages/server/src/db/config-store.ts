/**
 * Persistent configuration: devices, their secrets and the room's settings, in SQLite.
 * Only configuration lives here; live device state is in memory (see state/store.ts).
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { z } from 'zod';
import {
  repairVariableValue,
  SEGMENT_PATTERN,
  slugify,
  VARIABLE_ID_PATTERN,
  VariableDefinitionSchema,
  type DeviceConfig,
  type DeviceSecrets,
  type NamedId,
  type VariableDefinition,
  type VariableValue,
  type Zone,
} from '@enlighten/core';
import type { PowerSettings } from '../state/power-monitor.ts';
import { ChecklistTickStore } from './checklist-ticks.ts';
import { EntityLabelStore } from './entity-labels.ts';
import { MAX_NAME_LENGTH, MAX_QUICK_ACTIONS, RoomStore, type RoomRecord } from './rooms.ts';
import { VariableStore } from './variables.ts';
import { MIGRATIONS, deviceSecrets, devices, settings } from './schema.ts';

export interface DeviceRecord extends PowerSettings {
  id: string;
  driverId: string;
  label: string;
  /** Slugs of its earlier labels. References by those names keep working. */
  formerNames: string[];
  enabled: boolean;
  config: DeviceConfig;
  createdAt: number;
  updatedAt: number;
  /** Its room and zone (Admin › Rooms); null when it is in none. */
  roomId: string | null;
  zoneId: string | null;
}

/**
 * The server's site and room names and ids. The ids are part of every entity id and are
 * fixed once first-run setup has named them. The room here names the server, not one of the rooms it holds (Admin › Rooms): a
 * database from before rooms existed got its first room from it.
 */
export interface RoomSettings {
  site: NamedId;
  room: NamedId;
}

export interface NewDevice {
  driverId: string;
  label: string;
  enabled: boolean;
  config: DeviceConfig;
  secrets: DeviceSecrets;
  power?: Partial<PowerSettings>;
}

const ROOM_SETTINGS_KEY = 'room';

const NamedIdSchema = z.strictObject({
  id: z.string().regex(SEGMENT_PATTERN),
  name: z.string().min(1).max(200),
});
const RoomSettingsSchema = z.strictObject({ site: NamedIdSchema, room: NamedIdSchema });

const ConfigValueSchema = z.union([z.string(), z.number(), z.boolean()]);

const VariableExtras = z.strictObject({
  formerIds: z.array(z.string().regex(VARIABLE_ID_PATTERN)).optional(),
  value: z.union([z.boolean(), z.number(), z.string(), z.null()]).optional(),
  changedAt: z.number().int().optional(),
  changedBy: z.string().max(200).optional(),
});

/** A variable in the export: its definition, with its current value and earlier ids. */
export type VariableExport = VariableDefinition & z.infer<typeof VariableExtras>;

const VariableExportSchema = z
  .record(z.string(), z.unknown())
  .transform((raw, ctx): VariableExport => {
    const { formerIds, value, changedAt, changedBy, ...definition } = raw;
    const extras = VariableExtras.safeParse(
      Object.fromEntries(
        Object.entries({ formerIds, value, changedAt, changedBy }).filter(
          ([, v]) => v !== undefined,
        ),
      ),
    );
    const parsed = VariableDefinitionSchema.safeParse(definition);
    for (const issue of [
      ...(extras.success ? [] : extras.error.issues),
      ...(parsed.success ? [] : parsed.error.issues),
    ]) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
    }
    if (!extras.success || !parsed.success) return z.NEVER;
    return { ...parsed.data, ...extras.data };
  });

/** `<device id>/<entity key>`: without site and room, so it holds in another server too. */
export const PowerSourceRef = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/, 'must be "<device id>/<entity key>"');
export const MAX_POWER_SOURCES = 10;
export const StartupSeconds = z.number().int().min(0).max(3_600);

/** The JSON file an admin exports and imports. */
export const ConfigExportSchema = z.strictObject({
  format: z.literal('enlighten-config'),
  version: z.literal(1),
  exportedAt: z.string(),
  settings: RoomSettingsSchema,
  devices: z.array(
    z.strictObject({
      id: z.string().regex(SEGMENT_PATTERN),
      driverId: z.string().min(1),
      label: z.string(),
      formerNames: z.array(z.string().regex(SEGMENT_PATTERN)).optional(),
      enabled: z.boolean(),
      config: z.record(z.string(), ConfigValueSchema),
      secrets: z.record(z.string(), z.string()).optional(),
      /** In an export without secrets: which ones had a value, so an import can ask for them. */
      secretsSet: z.array(z.string()).optional(),
      /** Its room and zone, by id. */
      room: z.string().regex(SEGMENT_PATTERN).optional(),
      zone: z.string().regex(SEGMENT_PATTERN).optional(),
      /** What powers it (`<device id>/<entity key>`), its start-up time and "may be off". */
      poweredBy: z.array(PowerSourceRef).max(MAX_POWER_SOURCES).optional(),
      startupSeconds: StartupSeconds.optional(),
      mayBeOff: z.boolean().optional(),
    }),
  ),
  /**
   * Rooms, in order, with their overview's quick actions (entity ids). Files from before rooms
   * existed have none: their zones then go into one room named as in their settings.
   */
  rooms: z
    .array(
      z.strictObject({
        id: z.string().regex(SEGMENT_PATTERN),
        name: z.string().trim().min(1).max(MAX_NAME_LENGTH),
        quickActions: z.array(z.string().min(1).max(500)).max(MAX_QUICK_ACTIONS).optional(),
      }),
    )
    .optional(),
  /** Zones, in order, each with its room. Files from before they existed have none. */
  zones: z
    .array(
      z.strictObject({
        id: z.string().regex(SEGMENT_PATTERN),
        name: z.string().trim().min(1).max(MAX_NAME_LENGTH),
        room: z.string().regex(SEGMENT_PATTERN).optional(),
      }),
    )
    .optional(),
  /** Friendly names, rooms and zones of entities, by device id and entity key. */
  entities: z
    .array(
      z.strictObject({
        device: z.string().regex(SEGMENT_PATTERN),
        key: z.string().regex(SEGMENT_PATTERN),
        name: z.string().trim().min(1).max(MAX_NAME_LENGTH).optional(),
        room: z.string().regex(SEGMENT_PATTERN).optional(),
        zone: z.string().regex(SEGMENT_PATTERN).optional(),
      }),
    )
    .optional(),
  /** Enlighten's own variables, in order. Files from before they existed have none. */
  variables: z
    .array(VariableExportSchema)
    .max(1_000)
    .superRefine((list, ctx) => {
      const seen = new Set<string>();
      for (const v of list) {
        for (const id of [v.id, ...(v.formerIds ?? [])]) {
          if (seen.has(id)) ctx.addIssue({ code: 'custom', message: `variable id "${id}" twice` });
          seen.add(id);
        }
      }
    })
    .optional(),
});
export type ConfigExport = z.infer<typeof ConfigExportSchema>;

/** The names of the secrets that have a value. */
export function secretsWithValue(secrets: DeviceSecrets): string[] {
  return Object.keys(secrets).filter((name) => secrets[name] !== '');
}

/** A short random id that is also a valid entity-id segment, e.g. "k3x9q2mw". */
export function newDeviceId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(randomBytes(8), (byte) => alphabet[byte % alphabet.length]).join('');
}

export interface ConfigStoreOptions {
  /** A file path, or ":memory:" for tests. */
  path: string;
  /** Used only when the database has no room settings yet. */
  defaultSettings: { siteName: string; roomName: string };
}

export class ConfigStore {
  readonly #sqlite: Database.Database;
  readonly #db: BetterSQLite3Database;
  /** Rooms, zones and where devices are. */
  readonly rooms: RoomStore;
  /** Friendly names of entities, and their own rooms and zones. */
  readonly labels: EntityLabelStore;
  /** Ticks on checklists. */
  readonly checklistTicks: ChecklistTickStore;
  /** Enlighten's own variables. */
  readonly variables: VariableStore;

  constructor(options: ConfigStoreOptions) {
    if (options.path !== ':memory:') mkdirSync(dirname(options.path), { recursive: true });
    this.#sqlite = new Database(options.path);
    this.#sqlite.pragma('journal_mode = WAL');
    this.#sqlite.pragma('foreign_keys = ON');
    this.#migrate();
    this.#db = drizzle(this.#sqlite);
    this.rooms = new RoomStore(this.#db);
    this.labels = new EntityLabelStore(this.#db, this.rooms);
    this.checklistTicks = new ChecklistTickStore(this.#db);
    this.variables = new VariableStore(this.#db);
    this.#seedSettings(options.defaultSettings);
  }

  close(): void {
    this.#sqlite.close();
  }

  /** The database, for other stores that keep their tables in it (see auth/auth-store.ts). */
  get db(): BetterSQLite3Database {
    return this.#db;
  }

  // --- settings ---------------------------------------------------------------------------

  getSettings(): RoomSettings {
    const row = this.#db.select().from(settings).where(eq(settings.key, ROOM_SETTINGS_KEY)).get();
    return RoomSettingsSchema.parse(row?.value);
  }

  /** Name the site and room, ids too. Only for first-run setup, before anything uses the ids. */
  nameSite(names: { siteName: string; roomName: string }): RoomSettings {
    const next: RoomSettings = {
      site: { id: slugify(names.siteName), name: names.siteName },
      room: { id: slugify(names.roomName), name: names.roomName },
    };
    this.#writeSettings(RoomSettingsSchema.parse(next));
    return next;
  }

  /** Rename the site or room. Their ids are fixed, because every entity id contains them. */
  renameRoom(names: { siteName?: string; roomName?: string }): RoomSettings {
    const current = this.getSettings();
    const next: RoomSettings = {
      site: { ...current.site, name: names.siteName ?? current.site.name },
      room: { ...current.room, name: names.roomName ?? current.room.name },
    };
    this.#writeSettings(RoomSettingsSchema.parse(next));
    return next;
  }

  /**
   * Small runtime state that must survive a restart (whether the service lock is on, which
   * automations are turned off), by key. Not part of the config export.
   */
  getValue(key: string): unknown {
    if (key === ROOM_SETTINGS_KEY) throw new Error(`"${key}" is reserved`);
    return this.#db.select().from(settings).where(eq(settings.key, key)).get()?.value;
  }

  setValue(key: string, value: unknown): void {
    if (key === ROOM_SETTINGS_KEY) throw new Error(`"${key}" is reserved`);
    this.#db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } })
      .run();
  }

  // --- devices ----------------------------------------------------------------------------

  listDevices(): DeviceRecord[] {
    return this.#db.select().from(devices).orderBy(devices.createdAt).all();
  }

  getDevice(id: string): DeviceRecord | undefined {
    return this.#db.select().from(devices).where(eq(devices.id, id)).get();
  }

  getSecrets(id: string): DeviceSecrets {
    const row = this.#db.select().from(deviceSecrets).where(eq(deviceSecrets.deviceId, id)).get();
    return row?.secrets ?? {};
  }

  createDevice(input: NewDevice): DeviceRecord {
    const now = Date.now();
    let id = newDeviceId();
    while (this.getDevice(id)) id = newDeviceId();
    const record: DeviceRecord = {
      id,
      driverId: input.driverId,
      label: input.label,
      formerNames: [],
      enabled: input.enabled,
      config: input.config,
      createdAt: now,
      updatedAt: now,
      roomId: null,
      zoneId: null,
      poweredBy: input.power?.poweredBy ?? [],
      startupSeconds: input.power?.startupSeconds ?? null,
      mayBeOff: input.power?.mayBeOff ?? false,
    };
    this.#db.transaction((tx) => {
      this.#takeNames(id, [slugify(input.label)]);
      tx.insert(devices).values(record).run();
      tx.insert(deviceSecrets).values({ deviceId: id, secrets: input.secrets }).run();
    });
    return record;
  }

  /** A new label's old name is remembered, so references by that name keep working. */
  updateDevice(
    id: string,
    patch: Partial<Pick<DeviceRecord, 'label' | 'enabled' | 'config' | keyof PowerSettings>> & {
      secrets?: DeviceSecrets;
    },
  ): DeviceRecord | undefined {
    const { secrets, ...fields } = patch;
    const before = this.getDevice(id);
    if (!before) return undefined;
    const oldName = slugify(before.label);
    const newName = slugify(patch.label ?? before.label);
    const renamed = oldName !== newName;
    const formerNames = renamed
      ? [...before.formerNames.filter((n) => n !== oldName && n !== newName), oldName]
      : before.formerNames;
    this.#db.transaction((tx) => {
      if (renamed) this.#takeNames(id, [oldName, newName]);
      tx.update(devices)
        .set({ ...fields, formerNames, updatedAt: Date.now() })
        .where(eq(devices.id, id))
        .run();
      if (secrets) {
        tx.insert(deviceSecrets)
          .values({ deviceId: id, secrets })
          .onConflictDoUpdate({ target: deviceSecrets.deviceId, set: { secrets } })
          .run();
      }
    });
    return this.getDevice(id);
  }

  /** Devices it powered are no longer powered by anything it had. */
  deleteDevice(id: string): boolean {
    return this.#db.transaction((tx) => {
      for (const other of this.listDevices()) {
        const kept = other.poweredBy.filter((ref) => !ref.startsWith(`${id}/`));
        if (kept.length === other.poweredBy.length) continue;
        tx.update(devices).set({ poweredBy: kept }).where(eq(devices.id, other.id)).run();
      }
      return tx.delete(devices).where(eq(devices.id, id)).run().changes > 0;
    });
  }

  /** A name means the device that had it last: other devices no longer answer to it. */
  #takeNames(id: string, names: string[]): void {
    for (const other of this.listDevices()) {
      const kept = other.formerNames.filter((name) => !names.includes(name));
      if (other.id === id || kept.length === other.formerNames.length) continue;
      this.#db.update(devices).set({ formerNames: kept }).where(eq(devices.id, other.id)).run();
    }
  }

  // --- export / import --------------------------------------------------------------------

  exportConfig(options: { includeSecrets: boolean }): ConfigExport {
    return {
      format: 'enlighten-config',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: this.getSettings(),
      devices: this.listDevices().map((device) => {
        const secrets = this.getSecrets(device.id);
        const secretsSet = secretsWithValue(secrets);
        return {
          id: device.id,
          driverId: device.driverId,
          label: device.label,
          ...(device.formerNames.length > 0 ? { formerNames: device.formerNames } : {}),
          enabled: device.enabled,
          config: device.config,
          ...(options.includeSecrets ? { secrets } : secretsSet.length > 0 ? { secretsSet } : {}),
          ...(device.roomId ? { room: device.roomId } : {}),
          ...(device.zoneId ? { zone: device.zoneId } : {}),
          ...(device.poweredBy.length > 0 ? { poweredBy: device.poweredBy } : {}),
          ...(device.startupSeconds !== null ? { startupSeconds: device.startupSeconds } : {}),
          ...(device.mayBeOff ? { mayBeOff: true } : {}),
        };
      }),
      rooms: this.rooms.list(),
      zones: this.rooms.listZones(),
      entities: this.labels.list().map((label) => ({
        device: label.deviceId,
        key: label.key,
        ...(label.name ? { name: label.name } : {}),
        ...(label.room ? { room: label.room } : {}),
        ...(label.zone ? { zone: label.zone } : {}),
      })),
      variables: this.variables.list().map((v): VariableExport => ({
        ...v.definition,
        ...(v.formerIds.length > 0 ? { formerIds: v.formerIds } : {}),
        value: v.value,
        ...(v.changedAt !== undefined ? { changedAt: v.changedAt } : {}),
        ...(v.changedBy !== undefined ? { changedBy: v.changedBy } : {}),
      })),
    };
  }

  /**
   * Replace every device with those in an export, keeping their ids so dashboards that refer
   * to them keep working. The room settings are kept unless `restoreSettings` is set, so a
   * room's setup can be cloned into another room's instance. A device the export gives no
   * secrets for keeps the ones stored here, if it is the same device with the same driver.
   * Rooms, zones and friendly names are replaced by the file's; a file from before rooms existed
   * gets one room, named as in its settings, holding its zones and devices (as the database
   * migration does), and a file from before friendly names keeps those of the devices it still
   * has. Panels' home rooms are kept where the room still exists. Variables are replaced by the file's, keeping their
   * values where they still fit; a file from before variables existed keeps those stored here.
   */
  importConfig(data: ConfigExport, options: { restoreSettings: boolean }): void {
    const now = Date.now();
    // Removing the devices removes their labels; a file without labels keeps those stored here.
    const labelsBefore = this.labels.list();
    const panelRooms = this.#sqlite
      .prepare('SELECT id, room_id AS room FROM panels WHERE room_id IS NOT NULL')
      .all() as { id: string; room: string }[];
    const { rooms: fileRooms, zones: fileZones, oldFile } = importedRooms(data);
    this.#db.transaction((tx) => {
      const stored = new Map(
        this.listDevices().map((d) => [
          d.id,
          { driverId: d.driverId, secrets: this.getSecrets(d.id) },
        ]),
      );
      tx.delete(devices).run();
      this.rooms.replaceAll(tx, { rooms: fileRooms, zones: fileZones });
      const roomIds = new Set(fileRooms.map((r) => r.id));
      const zoneRooms = new Map(fileZones.map((z) => [z.id, z.room]));
      for (const device of data.devices) {
        const before = stored.get(device.id);
        const kept = before?.driverId === device.driverId ? before.secrets : {};
        tx.insert(devices)
          .values({
            id: device.id,
            driverId: device.driverId,
            label: device.label,
            formerNames: device.formerNames ?? [],
            enabled: device.enabled,
            config: device.config,
            createdAt: now,
            updatedAt: now,
            ...placeOf(device, roomIds, zoneRooms, oldFile ? fileRooms[0]?.id : undefined),
            poweredBy: device.poweredBy ?? [],
            startupSeconds: device.startupSeconds ?? null,
            mayBeOff: device.mayBeOff ?? false,
          })
          .run();
        tx.insert(deviceSecrets)
          .values({ deviceId: device.id, secrets: device.secrets ?? kept })
          .run();
      }
      const deviceIds = new Set(data.devices.map((d) => d.id));
      if (data.entities || data.zones || data.rooms) {
        this.labels.restore(
          tx,
          (data.entities ?? []).map(({ device, key, name, room, zone }) => ({
            deviceId: device,
            key,
            ...(name ? { name } : {}),
            ...(room ? { room } : {}),
            ...(zone ? { zone } : {}),
          })),
          deviceIds,
        );
      } else {
        this.labels.restore(tx, labelsBefore, deviceIds);
      }
      for (const { id, room } of panelRooms) {
        if (roomIds.has(room)) this.rooms.placePanel(id, room);
      }
      if (data.variables) {
        this.variables.replaceAll(
          tx,
          data.variables.map(({ formerIds, value, changedAt, changedBy, ...definition }) => ({
            definition,
            formerIds: formerIds ?? [],
            value: repairVariableValue(definition, value as VariableValue),
            ...(changedAt !== undefined ? { changedAt } : {}),
            ...(changedBy !== undefined ? { changedBy } : {}),
          })),
        );
      }
      if (options.restoreSettings) {
        tx.insert(settings)
          .values({ key: ROOM_SETTINGS_KEY, value: data.settings })
          .onConflictDoUpdate({ target: settings.key, set: { value: data.settings } })
          .run();
      }
    });
  }

  // --- internals --------------------------------------------------------------------------

  #migrate(): void {
    const applied = this.#sqlite.pragma('user_version', { simple: true }) as number;
    for (let version = applied; version < MIGRATIONS.length; version++) {
      this.#sqlite.transaction(() => {
        this.#sqlite.exec(MIGRATIONS[version]!);
        this.#sqlite.pragma(`user_version = ${version + 1}`);
      })();
    }
  }

  #seedSettings(defaults: { siteName: string; roomName: string }): void {
    const exists = this.#db
      .select()
      .from(settings)
      .where(eq(settings.key, ROOM_SETTINGS_KEY))
      .get();
    if (exists) return;
    this.#writeSettings({
      site: { id: slugify(defaults.siteName), name: defaults.siteName },
      room: { id: slugify(defaults.roomName), name: defaults.roomName },
    });
  }

  #writeSettings(value: RoomSettings): void {
    this.#db
      .insert(settings)
      .values({ key: ROOM_SETTINGS_KEY, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } })
      .run();
  }
}

/**
 * The rooms and zones an import brings. A file from before rooms existed (`oldFile`) gets one
 * room, from its settings, if it has any zones or devices: its zones go in it.
 */
function importedRooms(data: ConfigExport): {
  rooms: RoomRecord[];
  zones: Zone[];
  oldFile: boolean;
} {
  if (data.rooms) {
    const ids = new Set(data.rooms.map((r) => r.id));
    return {
      rooms: data.rooms.map((r) => ({
        id: r.id,
        name: r.name,
        quickActions: r.quickActions ?? [],
      })),
      zones: (data.zones ?? []).flatMap((z) =>
        z.room && ids.has(z.room) ? [{ id: z.id, name: z.name, room: z.room }] : [],
      ),
      oldFile: false,
    };
  }
  if ((data.zones ?? []).length === 0 && data.devices.length === 0) {
    return { rooms: [], zones: [], oldFile: true };
  }
  const room = { id: data.settings.room.id, name: data.settings.room.name, quickActions: [] };
  return {
    rooms: [room],
    zones: (data.zones ?? []).map((z) => ({ id: z.id, name: z.name, room: room.id })),
    oldFile: true,
  };
}

/** A device's stored room and zone, if they are in the import. */
function placeOf(
  device: { room?: string | undefined; zone?: string | undefined },
  roomIds: ReadonlySet<string>,
  zoneRooms: ReadonlyMap<string, string>,
  everyDeviceIn: string | undefined,
): { roomId: string | null; zoneId: string | null } {
  if (everyDeviceIn) return { roomId: everyDeviceIn, zoneId: null };
  const zoneRoom = device.zone ? zoneRooms.get(device.zone) : undefined;
  if (zoneRoom) return { roomId: zoneRoom, zoneId: device.zone! };
  return { roomId: device.room && roomIds.has(device.room) ? device.room : null, zoneId: null };
}
