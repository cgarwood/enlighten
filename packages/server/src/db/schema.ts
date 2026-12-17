import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { DeviceConfig, DeviceSecrets } from '@enlighten/core';

export const devices = sqliteTable('devices', {
  id: text('id').primaryKey(),
  driverId: text('driver_id').notNull(),
  label: text('label').notNull(),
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
];
