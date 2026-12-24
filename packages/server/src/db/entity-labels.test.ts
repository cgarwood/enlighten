import { afterEach, describe, expect, it } from 'vitest';
import { ConfigExportSchema, ConfigStore } from './config-store.ts';
import { LabelError, labelKey } from './entity-labels.ts';
import { StateStore } from '../state/store.ts';

const stores: ConfigStore[] = [];

function open(roomName = 'Main Room') {
  const store = new ConfigStore({
    path: ':memory:',
    defaultSettings: { siteName: 'Example Church', roomName },
  });
  stores.push(store);
  return store;
}

function withDevice(store = open(), label = 'dLive') {
  const device = store.createDevice({
    driverId: 'simulator',
    label,
    enabled: true,
    config: {},
    secrets: {},
  });
  return { store, labels: store.labels, deviceId: device.id };
}

afterEach(() => stores.splice(0).forEach((s) => s.close()));

describe('EntityLabelStore', () => {
  it('sets, changes and clears a friendly name and zone', () => {
    const { labels, deviceId } = withDevice();
    const stage = labels.createZone('Stage');
    expect(labels.set(deviceId, 'ch3', { name: ' Pastor mic ' })).toEqual({
      deviceId,
      key: 'ch3',
      name: 'Pastor mic',
    });
    labels.set(deviceId, 'ch3', { zone: stage.id });
    expect(labels.list()).toEqual([{ deviceId, key: 'ch3', name: 'Pastor mic', zone: stage.id }]);
    labels.set(deviceId, 'ch3', { name: '' });
    expect(labels.list()).toEqual([{ deviceId, key: 'ch3', zone: stage.id }]);
    labels.set(deviceId, 'ch3', { zone: null });
    expect(labels.list()).toEqual([]);
  });

  it('refuses unknown devices and zones and bad keys', () => {
    const { labels, deviceId } = withDevice();
    expect(() => labels.set('nope', 'ch1', { name: 'x' })).toThrow(LabelError);
    expect(() => labels.set(deviceId, 'ch1', { zone: 'nope' })).toThrow('No zone');
    expect(() => labels.set(deviceId, 'Bad Key', { name: 'x' })).toThrow('not an entity key');
    expect(() => labels.set(deviceId, 'ch1', { name: 'x'.repeat(201) })).toThrow('at most');
  });

  it('adds, renames, orders and removes zones; entities in a removed zone keep their names', () => {
    const { labels, deviceId } = withDevice();
    const stage = labels.createZone('Stage');
    const booth = labels.createZone('Booth');
    const lobby = labels.createZone('Lobby');
    expect(() => labels.createZone('stage')).toThrow('already a zone');
    expect(() => labels.createZone('  ')).toThrow('Give the zone a name');
    expect(labels.renameZone(booth.id, 'Sound booth')).toEqual({ ...booth, name: 'Sound booth' });
    expect(() => labels.renameZone(booth.id, 'Lobby')).toThrow('already a zone');

    expect(labels.reorderZones([lobby.id, stage.id]).map((z) => z.name)).toEqual([
      'Lobby',
      'Stage',
      'Sound booth',
    ]);
    expect(() => labels.reorderZones(['nope'])).toThrow('No zone');

    labels.set(deviceId, 'ch1', { name: 'Pastor mic', zone: stage.id });
    labels.set(deviceId, 'ch2', { zone: stage.id });
    labels.deleteZone(stage.id);
    expect(labels.listZones().map((z) => z.name)).toEqual(['Lobby', 'Sound booth']);
    expect(labels.list()).toEqual([{ deviceId, key: 'ch1', name: 'Pastor mic' }]);
  });

  it('survives renaming the device and goes with the device when it is removed', () => {
    const { store, labels, deviceId } = withDevice();
    labels.set(deviceId, 'ch1', { name: 'Pastor mic' });
    store.updateDevice(deviceId, { label: 'Main mixer' });
    expect(labels.overlay().get(labelKey(deviceId, 'ch1'))).toEqual({ name: 'Pastor mic' });
    store.deleteDevice(deviceId);
    expect(labels.list()).toEqual([]);
  });

  it('round-trips through an export into another room', () => {
    const { store, labels, deviceId } = withDevice();
    const stage = labels.createZone('Stage');
    labels.createZone('Booth');
    labels.set(deviceId, 'ch1', { name: 'Pastor mic', zone: stage.id });
    const file = ConfigExportSchema.parse(
      JSON.parse(JSON.stringify(store.exportConfig({ includeSecrets: false }))),
    );
    expect(file.zones?.map((z) => z.name)).toEqual(['Stage', 'Booth']);
    expect(file.entities).toEqual([
      { device: deviceId, key: 'ch1', name: 'Pastor mic', zone: stage.id },
    ]);

    const target = open('Chapel');
    target.labels.createZone('Old zone');
    target.importConfig(file, { restoreSettings: false });
    expect(target.labels.listZones()).toEqual(labels.listZones());
    expect(target.labels.list()).toEqual(labels.list());
  });

  it('keeps stored labels when importing a file from before labels existed', () => {
    const { store, labels, deviceId } = withDevice();
    const other = withDevice(store, 'ATEM').deviceId;
    const stage = labels.createZone('Stage');
    labels.set(deviceId, 'ch1', { name: 'Pastor mic', zone: stage.id });
    labels.set(other, 'me1', { name: 'Program' });
    const {
      zones: _zones,
      entities: _entities,
      ...file
    } = store.exportConfig({
      includeSecrets: false,
    });
    store.importConfig(
      { ...file, devices: file.devices.filter((d) => d.id === deviceId) },
      { restoreSettings: false },
    );
    expect(labels.list()).toEqual([{ deviceId, key: 'ch1', name: 'Pastor mic', zone: stage.id }]);
  });
});

describe('StateStore labels', () => {
  it('shows the friendly name and zone, keeping the driver name, and resends on change', () => {
    const state = new StateStore({ site: 'example-church', room: 'main-room' });
    const events: unknown[] = [];
    state.subscribe((e) => events.push(e));
    state.setDeviceEntities('dev1', [{ key: 'ch3', name: 'Input 3', capabilities: { mute: {} } }]);
    const id = state.entityId('dev1', 'ch3');
    expect(state.get(id)?.definition).toMatchObject({ name: 'Input 3' });
    expect(state.get(id)?.definition.driverName).toBeUndefined();

    events.length = 0;
    const zone = { id: 'stage', name: 'Stage' };
    state.setLabels(new Map([['dev1/ch3', { name: 'Pastor mic', zone }]]));
    expect(state.get(id)?.definition).toMatchObject({
      name: 'Pastor mic',
      driverName: 'Input 3',
      zone,
    });
    expect(events).toMatchObject([{ type: 'entities', upsert: [{ definition: { id } }] }]);

    // The driver redefining it keeps the label; the same definition again sends nothing.
    events.length = 0;
    state.setDeviceEntities('dev1', [{ key: 'ch3', name: 'Input 3', capabilities: { mute: {} } }]);
    expect(events).toEqual([]);
    state.setDeviceEntities('dev1', [{ key: 'ch3', name: 'Ch 3', capabilities: { mute: {} } }]);
    expect(state.get(id)?.definition).toMatchObject({ name: 'Pastor mic', driverName: 'Ch 3' });

    state.setLabels(new Map());
    expect(state.get(id)?.definition).toEqual(
      expect.not.objectContaining({ driverName: expect.anything() as unknown }),
    );
    expect(state.get(id)?.definition.name).toBe('Ch 3');
  });
});
