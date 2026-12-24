import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { DeviceConfig, DeviceSecrets, UserRole } from '@enlighten/core';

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
  /** Its earlier names, which dashboards and the service lock may still use. */
  formerNames: text('former_names', { mode: 'json' }).$type<string[]>().notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: integer('created_at').notNull(),
  /** User id of the adopting admin; not a foreign key, so removing the user keeps the panel. */
  adoptedBy: text('adopted_by'),
  lastSeenAt: integer('last_seen_at'),
});

/** Rooms and zones an admin groups entities into, in their order. */
export const zones = sqliteTable('zones', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  position: integer('position').notNull(),
});

/**
 * Friendly names and zones of entities, by device id and entity key: entity ids contain the
 * device's id, not its label, so a renamed device keeps them. Kept while the device is offline;
 * removed with the device.
 */
export const entityLabels = sqliteTable(
  'entity_labels',
  {
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    entityKey: text('entity_key').notNull(),
    name: text('name'),
    zoneId: text('zone_id').references(() => zones.id, { onDelete: 'set null' }),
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
];
