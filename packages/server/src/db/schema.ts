import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { DeviceConfig, DeviceSecrets, UserRole } from '@enlighten/core';
import type { PanelLockConfig } from '../auth/panel-locks.ts';

export const devices = sqliteTable('devices', {
  id: text('id').primaryKey(),
  driverId: text('driver_id').notNull(),
  label: text('label').notNull(),
  /** Slugs of its earlier labels, which dashboards and automations may still use. */
  formerNames: text('former_names', { mode: 'json' }).$type<string[]>().notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull(),
  config: text('config', { mode: 'json' }).$type<DeviceConfig>().notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  /** The room it is in; its entities are there too unless they say otherwise. */
  roomId: text('room_id').references(() => rooms.id, { onDelete: 'set null' }),
  /** What powers it, as `<device id>/<entity key>`; see state/power-monitor.ts. */
  poweredBy: text('powered_by', { mode: 'json' }).$type<string[]>().notNull(),
  /** How long it may take to start; null for the default. */
  startupSeconds: integer('startup_seconds'),
  mayBeOff: integer('may_be_off', { mode: 'boolean' }).notNull(),
});

/** Kept apart from `devices` so exports and logs never include them by accident. */
export const deviceSecrets = sqliteTable('device_secrets', {
  deviceId: text('device_id')
    .primaryKey()
    .references(() => devices.id, { onDelete: 'cascade' }),
  secrets: text('secrets', { mode: 'json' }).$type<DeviceSecrets>().notNull(),
});

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).notNull(),
});

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  /** Unique, compared case-insensitively. */
  username: text('username').notNull(),
  displayName: text('display_name').notNull(),
  role: text('role').$type<UserRole>().notNull(),
  /** `scrypt$N$r$p$salt$hash`, see auth/passwords.ts. */
  passwordHash: text('password_hash').notNull(),
  disabled: integer('disabled', { mode: 'boolean' }).notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** Signed-in browsers. Only a hash of each session token is stored. */
export const sessions = sqliteTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  lastSeenAt: integer('last_seen_at').notNull(),
  userAgent: text('user_agent'),
});

/** Adopted wall panels. Only a hash of each panel's token is stored. */
export const panels = sqliteTable('panels', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** Its earlier names, which dashboards and variables may still use. */
  formerNames: text('former_names', { mode: 'json' }).$type<string[]>().notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: integer('created_at').notNull(),
  /** User id of the adopting admin; not a foreign key, so removing the user keeps the panel. */
  adoptedBy: text('adopted_by'),
  lastSeenAt: integer('last_seen_at'),
  /** What locks it, its PIN and how long that opens it; null until an admin chose. */
  lock: text('lock', { mode: 'json' }).$type<PanelLockConfig>(),
  /** Its home room, for organisation; not a limit. */
  roomId: text('room_id').references(() => rooms.id, { onDelete: 'set null' }),
});

/**
 * Rooms an admin organises devices, entities, panels and dashboards into, in their order, with
 * the quick actions the building overview offers for each (entity ids, usually scripts).
 */
export const rooms = sqliteTable('rooms', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  position: integer('position').notNull(),
  quickActions: text('quick_actions', { mode: 'json' }).$type<string[]>().notNull(),
});

/**
 * Friendly names of entities, and rooms that override their device's, by device id
 * and entity key: entity ids contain the device's id, not its label, so a renamed device keeps
 * them. Kept while the device is offline; removed with the device.
 */
export const entityLabels = sqliteTable(
  'entity_labels',
  {
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    entityKey: text('entity_key').notNull(),
    name: text('name'),
    roomId: text('room_id').references(() => rooms.id, { onDelete: 'set null' }),
  },
  (table) => [primaryKey({ columns: [table.deviceId, table.entityKey] })],
);

/**
 * Ticks on checklists (`checklist.<id>`), by the checklist's id and the item's, so every panel
 * sees the same list and a restart keeps it. `by` is the panel or person; null when the server
 * ticked it (`automatic`) or an automation did without a name.
 */
export const checklistTicks = sqliteTable(
  'checklist_ticks',
  {
    checklist: text('checklist').notNull(),
    item: text('item').notNull(),
    at: integer('at').notNull(),
    by: text('by'),
    automatic: integer('automatic', { mode: 'boolean' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.checklist, table.item] })],
);

/**
 * Enlighten's own variables (`variable.<id>`), defined under Admin › Variables: the definition
 * (type, its settings, who may change it) and the current value with when and by whom it was
 * last changed, so a restart keeps it. `settings` holds the type's own fields (min, max,
 * options...).
 */
export const variables = sqliteTable('variables', {
  id: text('id').primaryKey(),
  /** Ids it had before, which dashboards and automations may still use. */
  formerIds: text('former_ids', { mode: 'json' }).$type<string[]>().notNull(),
  name: text('name').notNull(),
  type: text('type').notNull(),
  settings: text('settings', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  change: text('change').notNull(),
  panels: text('panels', { mode: 'json' }).$type<string[]>().notNull(),
  initial: text('initial', { mode: 'json' }).$type<boolean | number | string | null>(),
  notes: text('notes'),
  position: integer('position').notNull(),
  value: text('value', { mode: 'json' }).$type<boolean | number | string | null>(),
  changedAt: integer('changed_at'),
  changedBy: text('changed_by'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** Each entry runs once, in order; `PRAGMA user_version` records how many have run. */
export const MIGRATIONS: string[] = [
  `CREATE TABLE devices (
     id TEXT PRIMARY KEY,
     driver_id TEXT NOT NULL,
     label TEXT NOT NULL,
     enabled INTEGER NOT NULL,
     config TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE TABLE device_secrets (
     device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
     secrets TEXT NOT NULL
   );
   CREATE TABLE settings (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );`,
  `CREATE TABLE users (
     id TEXT PRIMARY KEY,
     username TEXT NOT NULL UNIQUE COLLATE NOCASE,
     display_name TEXT NOT NULL,
     role TEXT NOT NULL,
     password_hash TEXT NOT NULL,
     disabled INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL,
     user_agent TEXT
   );
   CREATE INDEX sessions_user_id ON sessions(user_id);
   CREATE TABLE panels (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL,
     adopted_by TEXT,
     last_seen_at INTEGER
   );`,
  `ALTER TABLE devices ADD COLUMN former_names TEXT NOT NULL DEFAULT '[]';`,
  `ALTER TABLE panels ADD COLUMN former_names TEXT NOT NULL DEFAULT '[]';`,
  `CREATE TABLE zones (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL UNIQUE COLLATE NOCASE,
     position INTEGER NOT NULL
   );
   CREATE TABLE entity_labels (
     device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
     entity_key TEXT NOT NULL,
     name TEXT,
     zone_id TEXT REFERENCES zones(id) ON DELETE SET NULL,
     PRIMARY KEY (device_id, entity_key)
   );
   CREATE INDEX entity_labels_zone_id ON entity_labels(zone_id);`,
  `CREATE TABLE checklist_ticks (
     checklist TEXT NOT NULL,
     item TEXT NOT NULL,
     at INTEGER NOT NULL,
     by TEXT,
     automatic INTEGER NOT NULL,
     PRIMARY KEY (checklist, item)
   );`,
  `CREATE TABLE variables (
     id TEXT PRIMARY KEY,
     former_ids TEXT NOT NULL DEFAULT '[]',
     name TEXT NOT NULL,
     type TEXT NOT NULL,
     settings TEXT NOT NULL,
     change TEXT NOT NULL,
     panels TEXT NOT NULL DEFAULT '[]',
     initial TEXT,
     notes TEXT,
     position INTEGER NOT NULL,
     value TEXT,
     changed_at INTEGER,
     changed_by TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );`,
  // Several rooms in one server. Zones move into rooms (a zone's name is unique within its room
  // only), so the zone and label tables are rebuilt; dropping a table runs its foreign keys'
  // ON DELETE actions, hence the new tables are filled before the old ones go. A database in
  // use gets one room, named and identified as in its settings, holding its zones and devices.
  `CREATE TABLE rooms (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL UNIQUE COLLATE NOCASE,
     position INTEGER NOT NULL,
     quick_actions TEXT NOT NULL DEFAULT '[]'
   );
   INSERT INTO rooms (id, name, position, quick_actions)
     SELECT json_extract(value, '$.room.id'), json_extract(value, '$.room.name'), 0, '[]'
     FROM settings
     WHERE key = 'room' AND (EXISTS (SELECT 1 FROM zones) OR EXISTS (SELECT 1 FROM devices));
   CREATE TABLE zones_new (
     id TEXT PRIMARY KEY,
     room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
     name TEXT NOT NULL COLLATE NOCASE,
     position INTEGER NOT NULL,
     UNIQUE (room_id, name)
   );
   INSERT INTO zones_new (id, room_id, name, position)
     SELECT id, (SELECT id FROM rooms LIMIT 1), name, position FROM zones;
   CREATE TABLE entity_labels_new (
     device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
     entity_key TEXT NOT NULL,
     name TEXT,
     room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL,
     zone_id TEXT REFERENCES zones_new(id) ON DELETE SET NULL,
     PRIMARY KEY (device_id, entity_key)
   );
   INSERT INTO entity_labels_new (device_id, entity_key, name, room_id, zone_id)
     SELECT device_id, entity_key, name,
       CASE WHEN zone_id IS NULL THEN NULL ELSE (SELECT id FROM rooms LIMIT 1) END, zone_id
     FROM entity_labels;
   DROP TABLE entity_labels;
   DROP TABLE zones;
   ALTER TABLE zones_new RENAME TO zones;
   ALTER TABLE entity_labels_new RENAME TO entity_labels;
   CREATE INDEX zones_room_id ON zones(room_id);
   CREATE INDEX entity_labels_zone_id ON entity_labels(zone_id);
   CREATE INDEX entity_labels_room_id ON entity_labels(room_id);
   ALTER TABLE devices ADD COLUMN room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL;
   ALTER TABLE devices ADD COLUMN zone_id TEXT REFERENCES zones(id) ON DELETE SET NULL;
   UPDATE devices SET room_id = (SELECT id FROM rooms LIMIT 1);
   ALTER TABLE panels ADD COLUMN room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL;`,
  // What powers a device, to tell one that is off from one with a problem.
  `ALTER TABLE devices ADD COLUMN powered_by TEXT NOT NULL DEFAULT '[]';
   ALTER TABLE devices ADD COLUMN startup_seconds INTEGER;
   ALTER TABLE devices ADD COLUMN may_be_off INTEGER NOT NULL DEFAULT 0;`,
  // What locks each panel, in place of one lock for the whole server.
  `ALTER TABLE panels ADD COLUMN lock TEXT;`,
  // Rooms are enough: zones go. What was in one stays in its room; an entity whose zone was in
  // its device's room follows its device again.
  `UPDATE entity_labels SET room_id = NULL
     WHERE zone_id IS NOT NULL
       AND room_id = (SELECT room_id FROM devices WHERE devices.id = entity_labels.device_id);
   DELETE FROM entity_labels WHERE name IS NULL AND room_id IS NULL;
   DROP INDEX entity_labels_zone_id;
   ALTER TABLE entity_labels DROP COLUMN zone_id;
   ALTER TABLE devices DROP COLUMN zone_id;
   DROP TABLE zones;`,
];
