import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { isValidSegment } from '@enlighten/core';
import { ConfigExportSchema, ConfigStore, newDeviceId } from './config-store.ts';
import { MIGRATIONS } from './schema.ts';

const DEFAULTS = { siteName: 'Example Church', roomName: 'Main Room' };
const stores: ConfigStore[] = [];
const dirs: string[] = [];

function open(path = ':memory:') {
  const store = new ConfigStore({ path, defaultSettings: DEFAULTS });
  stores.push(store);
  return store;
}

afterEach(() => {
  stores.splice(0).forEach((s) => s.close());
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

describe('ConfigStore', () => {
  it('upgrades a database from before devices had former names', () => {
    const dir = mkdtempSync(join(tmpdir(), 'enlighten-db-'));
    dirs.push(dir);
    const path = join(dir, 'old.db');
    const old = new Database(path);
    MIGRATIONS.slice(0, 2).forEach((sql) => old.exec(sql));
    old.exec(`INSERT INTO devices VALUES ('k3x9', 'atem', 'ATEM', 1, '{"host":"x"}', 1, 1)`);
    old.pragma('user_version = 2');
    old.close();
    expect(open(path).listDevices()).toMatchObject([
      { id: 'k3x9', label: 'ATEM', config: { host: 'x' }, formerNames: [] },
    ]);
  });

  it('seeds room settings from the defaults with slug ids', () => {
    expect(open().getSettings()).toEqual({
      site: { id: 'example-church', name: 'Example Church' },
      room: { id: 'main-room', name: 'Main Room' },
    });
  });

  it('renames the room without changing its id', () => {
    const store = open();
    store.renameRoom({ roomName: 'Sanctuary' });
    expect(store.getSettings().room).toEqual({ id: 'main-room', name: 'Sanctuary' });
  });

  it('creates, updates and deletes devices, keeping secrets apart', () => {
    const store = open();
    const device = store.createDevice({
      driverId: 'simulator',
      label: 'Sim',
      enabled: true,
      config: { channels: 4 },
      secrets: { password: 'pw' },
    });
    expect(isValidSegment(device.id)).toBe(true);
    expect(store.listDevices()).toEqual([device]);
    expect(store.getSecrets(device.id)).toEqual({ password: 'pw' });

    const updated = store.updateDevice(device.id, { label: 'Simulator', enabled: false });
    expect(updated).toMatchObject({ label: 'Simulator', enabled: false, config: { channels: 4 } });

    expect(store.deleteDevice(device.id)).toBe(true);
    expect(store.listDevices()).toEqual([]);
    expect(store.getSecrets(device.id)).toEqual({});
    expect(store.deleteDevice(device.id)).toBe(false);
  });

  it('remembers former names, until another device takes them', () => {
    const store = open();
    const add = (label: string) =>
      store.createDevice({ driverId: 'x', label, enabled: true, config: {}, secrets: {} }).id;
    const former = (id: string) => store.getDevice(id)?.formerNames;
    const a = add('dLive (sim)');
    store.updateDevice(a, { label: 'Main mixer' });
    store.updateDevice(a, { label: 'MAIN mixer!' }); // same name to a reference
    store.updateDevice(a, { enabled: false });
    expect(former(a)).toEqual(['dlive-sim']);
    store.updateDevice(a, { label: 'Front mixer' });
    expect(former(a)).toEqual(['dlive-sim', 'main-mixer']);

    // The export carries them.
    const target = open();
    target.importConfig(store.exportConfig({ includeSecrets: false }), { restoreSettings: false });
    expect(target.getDevice(a)?.formerNames).toEqual(['dlive-sim', 'main-mixer']);

    // Back to an earlier name: it is current again.
    store.updateDevice(a, { label: 'Main mixer' });
    expect(former(a)).toEqual(['dlive-sim', 'front-mixer']);

    const b = add('dLive (sim)');
    expect(former(a)).toEqual(['front-mixer']);
    store.updateDevice(b, { label: 'Front mixer' });
    expect(former(a)).toEqual([]);
    expect(former(b)).toEqual(['dlive-sim']);
  });

  it('leaves secrets out of exports unless asked', () => {
    const store = open();
    store.createDevice({
      driverId: 'atem',
      label: 'ATEM',
      enabled: true,
      config: { host: '10.0.0.9' },
      secrets: { key: 's3cret' },
    });

    const plain = store.exportConfig({ includeSecrets: false });
    expect(JSON.stringify(plain)).not.toContain('s3cret');
    expect(plain.devices[0]).toMatchObject({ secretsSet: ['key'] });
    expect(ConfigExportSchema.safeParse(plain).success).toBe(true);

    const full = store.exportConfig({ includeSecrets: true });
    expect(full.devices[0]?.secrets).toEqual({ key: 's3cret' });
  });

  it('imports into another instance, keeping device ids and that room’s settings', () => {
    const source = open();
    const device = source.createDevice({
      driverId: 'simulator',
      label: 'Sim',
      enabled: true,
      config: {},
      secrets: {},
    });
    const exported = source.exportConfig({ includeSecrets: false });

    const target = new ConfigStore({
      path: ':memory:',
      defaultSettings: { siteName: 'Example Church', roomName: 'Second Room' },
    });
    stores.push(target);
    target.createDevice({ driverId: 'old', label: 'Old', enabled: true, config: {}, secrets: {} });

    target.importConfig(exported, { restoreSettings: false });
    expect(target.listDevices().map((d) => d.id)).toEqual([device.id]);
    expect(target.getSettings().room.name).toBe('Second Room');

    target.importConfig(exported, { restoreSettings: true });
    expect(target.getSettings().room.name).toBe('Main Room');
  });

  it('keeps stored secrets when an import has none for that device', () => {
    const store = open();
    const add = (label: string) =>
      store.createDevice({
        driverId: 'http',
        label,
        enabled: true,
        config: {},
        secrets: { password: `${label} pw` },
      }).id;
    const [same, given, other] = [add('same'), add('given'), add('other')];
    const plain = store.exportConfig({ includeSecrets: false });
    plain.devices[1]!.secrets = { password: 'new' };
    plain.devices[2]!.driverId = 'atem';

    store.importConfig(plain, { restoreSettings: false });
    expect(store.getSecrets(same)).toEqual({ password: 'same pw' });
    expect(store.getSecrets(given)).toEqual({ password: 'new' });
    // Another driver's password isn't this one's.
    expect(store.getSecrets(other)).toEqual({});
  });

  it('persists to disk and does not re-run migrations on reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'enlighten-'));
    dirs.push(dir);
    const path = join(dir, 'nested', 'enlighten.db');

    const first = open(path);
    first.createDevice({
      driverId: 'simulator',
      label: 'Sim',
      enabled: true,
      config: {},
      secrets: {},
    });
    first.close();
    stores.pop();

    const second = open(path);
    expect(second.listDevices()).toHaveLength(1);
  });

  it('generates ids that are valid id segments', () => {
    for (let i = 0; i < 100; i++) expect(isValidSegment(newDeviceId())).toBe(true);
  });
});
