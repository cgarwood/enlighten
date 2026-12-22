import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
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
];
