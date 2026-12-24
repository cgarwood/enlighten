import { afterEach, describe, expect, it } from 'vitest';
import { ConfigExportSchema, ConfigStore } from './config-store.ts';
import { LabelError } from './entity-labels.ts';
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
  it('sets, changes and clears a friendly name and its own zone', () => {
    const { store, labels, deviceId } = withDevice();
    const main = store.rooms.create('Main room');
    const stage = store.rooms.createZone(main.id, 'Stage');
    expect(labels.set(deviceId, 'ch3', { name: ' Pastor mic ' })).toEqual({
      deviceId,
      key: 'ch3',
      name: 'Pastor mic',
    });
    // A zone brings its room along.
    labels.set(deviceId, 'ch3', { zone: stage.id });
    expect(labels.list()).toEqual([
      { deviceId, key: 'ch3', name: 'Pastor mic', room: main.id, zone: stage.id },
    ]);
    labels.set(deviceId, 'ch3', { name: '' });
    expect(labels.list()).toEqual([{ deviceId, key: 'ch3', room: main.id, zone: stage.id }]);
    labels.set(deviceId, 'ch3', { zone: null });
    expect(labels.list()).toEqual([{ deviceId, key: 'ch3', room: main.id }]);
    labels.set(deviceId, 'ch3', { room: null });
    expect(labels.list()).toEqual([]);
  });

  it('refuses unknown devices, rooms and zones, a zone of another room, and bad keys', () => {
    const { store, labels, deviceId } = withDevice();
    const main = store.rooms.create('Main room');
    const kids = store.rooms.create('Kids room');
    const stage = store.rooms.createZone(main.id, 'Stage');
    expect(() => labels.set('nope', 'ch1', { name: 'x' })).toThrow(LabelError);
    expect(() => labels.set(deviceId, 'ch1', { zone: 'nope' })).toThrow('No zone');
    expect(() => labels.set(deviceId, 'ch1', { room: 'nope' })).toThrow('No room');
    expect(() => labels.set(deviceId, 'ch1', { room: kids.id, zone: stage.id })).toThrow(
      "isn't in room",
    );
    expect(() => labels.set(deviceId, 'Bad Key', { name: 'x' })).toThrow('not an entity key');
    expect(() => labels.set(deviceId, 'ch1', { name: 'x'.repeat(201) })).toThrow('at most');
  });

  it('moving to another room drops a zone of the old one', () => {
    const { store, labels, deviceId } = withDevice();
    const main = store.rooms.create('Main room');
    const kids = store.rooms.create('Kids room');
    const stage = store.rooms.createZone(main.id, 'Stage');
    labels.set(deviceId, 'ch1', { zone: stage.id });
    expect(labels.set(deviceId, 'ch1', { room: kids.id })).toEqual({
      deviceId,
      key: 'ch1',
      room: kids.id,
    });
  });

  it('survives renaming the device and goes with the device when it is removed', () => {
    const { store, labels, deviceId } = withDevice();
    labels.set(deviceId, 'ch1', { name: 'Pastor mic' });
    store.updateDevice(deviceId, { label: 'Main mixer' });
    expect(labels.lookup()(deviceId, 'ch1')).toEqual({ name: 'Pastor mic' });
    store.deleteDevice(deviceId);
    expect(labels.list()).toEqual([]);
  });

  it('round-trips through an export into another server', () => {
    const { store, labels, deviceId } = withDevice();
    const main = store.rooms.create('Main room');
    const stage = store.rooms.createZone(main.id, 'Stage');
    store.rooms.createZone(main.id, 'Booth');
    labels.set(deviceId, 'ch1', { name: 'Pastor mic', zone: stage.id });
    const file = ConfigExportSchema.parse(
      JSON.parse(JSON.stringify(store.exportConfig({ includeSecrets: false }))),
    );
    expect(file.zones?.map((z) => z.name)).toEqual(['Stage', 'Booth']);
    expect(file.entities).toEqual([
      { device: deviceId, key: 'ch1', name: 'Pastor mic', room: main.id, zone: stage.id },
    ]);

    const target = open('Chapel');
    const old = target.rooms.create('Old room');
    target.rooms.createZone(old.id, 'Old zone');
    target.importConfig(file, { restoreSettings: false });
    expect(target.rooms.list()).toEqual(store.rooms.list());
    expect(target.rooms.listZones()).toEqual(store.rooms.listZones());
    expect(target.labels.list()).toEqual(labels.list());
  });

  it('keeps stored labels when importing a file from before labels existed', () => {
    const { store, labels, deviceId } = withDevice();
    const other = withDevice(store, 'ATEM').deviceId;
    labels.set(deviceId, 'ch1', { name: 'Pastor mic' });
    labels.set(other, 'me1', { name: 'Program' });
    const {
      zones: _zones,
      rooms: _rooms,
      entities: _entities,
      ...file
    } = store.exportConfig({
      includeSecrets: false,
    });
    store.importConfig(
      { ...file, devices: file.devices.filter((d) => d.id === deviceId) },
      { restoreSettings: false },
    );
    expect(labels.list()).toEqual([{ deviceId, key: 'ch1', name: 'Pastor mic' }]);
  });
});

describe('StateStore labels', () => {
  it('shows the friendly name, room and zone, keeping the driver name, and resends on change', () => {
    const state = new StateStore({ site: 'example-church', room: 'main-room' });
    const events: unknown[] = [];
    state.subscribe((e) => events.push(e));
    state.setDeviceEntities('dev1', [{ key: 'ch3', name: 'Input 3', capabilities: { mute: {} } }]);
    const id = state.entityId('dev1', 'ch3');
    expect(state.get(id)?.definition).toMatchObject({ name: 'Input 3' });
    expect(state.get(id)?.definition.driverName).toBeUndefined();

    events.length = 0;
    const room = { id: 'main-room', name: 'Main room' };
    const zone = { id: 'stage', name: 'Stage' };
    state.setLabels(new Map([['dev1/ch3', { name: 'Pastor mic', room, zone }]]));
    expect(state.get(id)?.definition).toMatchObject({
      name: 'Pastor mic',
      driverName: 'Input 3',
      room,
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
