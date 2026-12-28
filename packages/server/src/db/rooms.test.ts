import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigExportSchema, ConfigStore } from './config-store.ts';
import { labelKey } from './entity-labels.ts';
import { MIGRATIONS } from './schema.ts';

const stores: ConfigStore[] = [];
const folders: string[] = [];

function open(file = ':memory:', roomName = 'Main Room') {
  const store = new ConfigStore({
    path: file,
    defaultSettings: { siteName: 'Example Church', roomName },
  });
  stores.push(store);
  return store;
}

function device(store: ConfigStore, label: string) {
  return store.createDevice({
    driverId: 'simulator',
    label,
    enabled: true,
    config: {},
    secrets: {},
  }).id;
}

afterEach(() => {
  stores.splice(0).forEach((s) => s.close());
  folders.splice(0).forEach((f) => rmSync(f, { recursive: true, force: true }));
});

/** A database as the server left it after its first `version` migrations. */
function oldDatabase(version: number, fill: (db: Database.Database) => void): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'enlighten-rooms-'));
  folders.push(folder);
  const file = path.join(folder, 'config.db');
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  MIGRATIONS.slice(0, version).forEach((sql, i) => {
    db.exec(sql);
    db.pragma(`user_version = ${i + 1}`);
  });
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(
    'room',
    JSON.stringify({
      site: { id: 'example-church', name: 'Example Church' },
      room: { id: 'sanctuary', name: 'Sanctuary' },
    }),
  );
  fill(db);
  db.close();
  return file;
}

/** Before rooms existed, and before zones were removed. */
const BEFORE_ROOMS = 7;
const WITH_ZONES = 10;

describe('migrating to rooms', () => {
  it('makes one room from the settings, holding the devices', () => {
    const file = oldDatabase(BEFORE_ROOMS, (db) => {
      const now = Date.now();
      db.prepare(
        `INSERT INTO devices (id, driver_id, label, enabled, config, created_at, updated_at)
         VALUES ('dlive1', 'simulator', 'dLive', 1, '{}', ?, ?)`,
      ).run(now, now);
      db.exec(`INSERT INTO zones (id, name, position) VALUES ('z-stage', 'Stage', 0), ('z-booth', 'Booth', 1);
        INSERT INTO entity_labels (device_id, entity_key, name, zone_id) VALUES
          ('dlive1', 'ip-1', 'Pastor mic', 'z-stage'),
          ('dlive1', 'ip-2', 'Choir', NULL);
        INSERT INTO panels (id, name, token_hash, created_at) VALUES ('p1', 'Stage left', 'h', 0);`);
    });
    const store = open(file);
    expect(store.rooms.list()).toEqual([{ id: 'sanctuary', name: 'Sanctuary', quickActions: [] }]);
    expect(store.getDevice('dlive1')).toMatchObject({ roomId: 'sanctuary' });
    expect(store.labels.list()).toEqual([
      { deviceId: 'dlive1', key: 'ip-1', name: 'Pastor mic' },
      { deviceId: 'dlive1', key: 'ip-2', name: 'Choir' },
    ]);
    // The settings stay as they were: they name the server, and every entity id contains them.
    expect(store.getSettings().room).toEqual({ id: 'sanctuary', name: 'Sanctuary' });
  });

  it('makes no room for a database with no devices', () => {
    const store = open(oldDatabase(BEFORE_ROOMS, () => {}));
    expect(store.rooms.list()).toEqual([]);
  });

  it('drops zones, leaving what was in them in its room', () => {
    const file = oldDatabase(WITH_ZONES, (db) => {
      db.exec(`INSERT INTO rooms (id, name, position) VALUES ('main', 'Main', 0), ('kids', 'Kids', 1);
        INSERT INTO zones (id, room_id, name, position) VALUES ('stage', 'main', 'Stage', 0), ('door', 'kids', 'Door', 0);
        INSERT INTO devices (id, driver_id, label, enabled, config, created_at, updated_at, room_id, zone_id)
          VALUES ('dlive1', 'simulator', 'dLive', 1, '{}', 0, 0, 'main', 'stage');
        INSERT INTO device_secrets (device_id, secrets) VALUES ('dlive1', '{"password":"x"}');
        INSERT INTO entity_labels (device_id, entity_key, name, room_id, zone_id) VALUES
          ('dlive1', 'ip-1', 'Pastor mic', 'main', 'stage'),
          ('dlive1', 'ip-2', NULL, 'main', 'stage'),
          ('dlive1', 'ip-3', NULL, 'kids', 'door'),
          ('dlive1', 'ip-4', NULL, 'main', NULL);`);
    });
    const store = open(file);
    expect(store.getDevice('dlive1')).toMatchObject({ roomId: 'main' });
    expect(store.getSecrets('dlive1')).toEqual({ password: 'x' });
    // In a zone of its device's room, an entity just follows its device now.
    expect(store.labels.list()).toEqual([
      { deviceId: 'dlive1', key: 'ip-1', name: 'Pastor mic' },
      { deviceId: 'dlive1', key: 'ip-3', room: 'kids' },
      { deviceId: 'dlive1', key: 'ip-4', room: 'main' },
    ]);
  });

  it('starts a new database with no rooms: one room needs none', () => {
    expect(open().rooms.list()).toEqual([]);
  });
});

describe('RoomStore', () => {
  it('makes ids from names that stay when a room is renamed, and orders rooms', () => {
    const store = open();
    const main = store.rooms.create(' Main room ');
    expect(main).toEqual({ id: 'main-room', name: 'Main room', quickActions: [] });
    expect(() => store.rooms.create('main ROOM')).toThrow('already a room');
    expect(() => store.rooms.create(' ')).toThrow('Give the room a name');
    store.rooms.update(main.id, { name: 'Auditorium' });
    // Its old name is free; the id it would have had is taken, so it gets another.
    expect(store.rooms.create('Main room').id).toBe('main-room-2');
    const kids = store.rooms.create('Kids room');
    expect(store.rooms.reorder([kids.id]).map((r) => r.id)).toEqual([
      'kids-room',
      'main-room',
      'main-room-2',
    ]);
    expect(() => store.rooms.reorder(['nope'])).toThrow('No room');
    expect(
      store.rooms.update(kids.id, { quickActions: ['a/b/c/d', 'a/b/c/d'] }).quickActions,
    ).toEqual(['a/b/c/d']);
  });

  it('places devices, and forgets them with the room', () => {
    const store = open();
    const main = store.rooms.create('Main room');
    const kids = store.rooms.create('Kids room');
    const id = device(store, 'dLive');
    store.rooms.placeDevice(id, kids.id);
    expect(store.rooms.devicePlacements()).toEqual(new Map([[id, kids.id]]));
    store.labels.set(id, 'ip-1', { room: main.id });
    store.rooms.remove(kids.id);
    expect(store.getDevice(id)).toMatchObject({ roomId: null });
    store.rooms.remove(main.id);
    // A label that only placed the entity says nothing any more.
    expect(store.labels.list()).toEqual([]);
    expect(() => store.rooms.placeDevice(id, 'nope')).toThrow('No room');
    expect(() => store.rooms.placeDevice('nope', null)).toThrow('No device');
  });

  it('gives entities their device’s room unless they set their own', () => {
    const store = open();
    const main = store.rooms.create('Main room');
    const kids = store.rooms.create('Kids room');
    const id = device(store, 'Power');
    store.rooms.placeDevice(id, main.id);
    store.labels.set(id, 'projector', { room: kids.id });
    store.labels.set(id, 'amp', { name: 'Amplifiers' });
    const lookup = store.labels.lookup(new Map([[labelKey('enlighten', 'script.x'), kids.id]]));
    const mainRef = { id: main.id, name: 'Main room' };
    expect(lookup(id, 'lights')).toEqual({ room: mainRef });
    expect(lookup(id, 'amp')).toEqual({
      name: 'Amplifiers',
      room: mainRef,
    });
    expect(lookup(id, 'projector')).toEqual({ room: { id: kids.id, name: 'Kids room' } });
    expect(lookup('enlighten', 'script.x')).toEqual({ room: { id: kids.id, name: 'Kids room' } });
    expect(lookup('enlighten', 'script.y')).toBeUndefined();
  });

  it('sets a panel’s home room', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'enlighten-rooms-'));
    folders.push(folder);
    const file = path.join(folder, 'config.db');
    const store = open(file);
    const main = store.rooms.create('Main room');
    const db = new Database(file);
    db.exec(`INSERT INTO panels (id, name, token_hash, created_at) VALUES ('p1', 'Door', 'h', 0)`);
    db.close();
    store.rooms.placePanel('p1', main.id);
    expect(() => store.rooms.placePanel('p1', 'nope')).toThrow('No room');
    expect(() => store.rooms.placePanel('p2', main.id)).toThrow('No such panel');
  });
});

describe('rooms in the config export', () => {
  it('round-trips rooms, quick actions and devices’ places', () => {
    const store = open();
    const main = store.rooms.create('Main room');
    const kids = store.rooms.create('Kids room');
    store.rooms.update(kids.id, { quickActions: ['example-church/main-room/enlighten/script.x'] });
    const a = device(store, 'dLive');
    const b = device(store, 'Kids power');
    store.rooms.placeDevice(a, main.id);
    store.rooms.placeDevice(b, kids.id);
    const file = ConfigExportSchema.parse(
      JSON.parse(JSON.stringify(store.exportConfig({ includeSecrets: false }))),
    );
    expect(file.devices.map((d) => d.room)).toEqual([main.id, kids.id]);
    const target = open(':memory:', 'Chapel');
    target.importConfig(file, { restoreSettings: false });
    expect(target.rooms.list()).toEqual(store.rooms.list());
    expect(target.rooms.devicePlacements()).toEqual(store.rooms.devicePlacements());
  });

  it('puts a file from before rooms existed into one room named as in its settings', () => {
    const store = open();
    const a = device(store, 'dLive');
    const exported = store.exportConfig({ includeSecrets: false });
    const { rooms: _rooms, ...old } = exported;
    const file = ConfigExportSchema.parse({
      ...old,
      entities: [{ device: a, key: 'ip-1', name: 'Pastor mic' }],
      devices: old.devices.map(({ room: _r, ...d }) => d),
    });
    const target = open(':memory:', 'Chapel');
    target.importConfig(file, { restoreSettings: false });
    expect(target.rooms.list()).toEqual([{ id: 'main-room', name: 'Main Room', quickActions: [] }]);
    expect(target.rooms.devicePlacements().get(a)).toBe('main-room');
    expect(target.labels.list()).toEqual([{ deviceId: a, key: 'ip-1', name: 'Pastor mic' }]);
  });
});
