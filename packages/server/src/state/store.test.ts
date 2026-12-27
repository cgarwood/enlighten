import { beforeEach, describe, expect, it } from 'vitest';
import { StateStore, type StoreEvent } from './store.ts';

const CH1 = 'demo/main/mixer/ch1';
const CH2 = 'demo/main/mixer/ch2';

const channel = (key: string) => ({
  key,
  name: key.toUpperCase(),
  capabilities: { level: {}, mute: {} },
});

describe('StateStore', () => {
  let store: StateStore;
  let events: StoreEvent[];

  beforeEach(() => {
    store = new StateStore({ site: 'demo', room: 'main' });
    events = [];
    store.subscribe((event) => events.push(event));
  });

  it('namespaces entities and reports them as offline until the device is ok', () => {
    store.setDeviceEntities('mixer', [channel('ch1')]);
    const snapshot = store.get(CH1);
    expect(snapshot?.definition).toMatchObject({ id: CH1, deviceId: 'mixer', key: 'ch1' });
    expect(snapshot?.availability).toEqual({ online: false, reason: 'Connecting' });

    events.length = 0;
    store.setDeviceStatus('mixer', 'ok');
    expect(events).toEqual([
      { type: 'device-status', deviceId: 'mixer', status: 'ok', condition: 'online' },
      { type: 'availability', changes: { [CH1]: { online: true } } },
    ]);
  });

  it('greys out every entity when the device drops, with the driver message as reason', () => {
    store.setDeviceEntities('mixer', [channel('ch1'), channel('ch2')]);
    store.setDeviceStatus('mixer', 'ok');
    events.length = 0;

    store.setDeviceStatus('mixer', 'disconnected', 'Socket closed');
    expect(events.at(-1)).toEqual({
      type: 'availability',
      changes: {
        [CH1]: { online: false, reason: 'Socket closed' },
        [CH2]: { online: false, reason: 'Socket closed' },
      },
    });
  });

  it('keeps entities usable while the device only has a warning', () => {
    store.setDeviceEntities('mixer', [channel('ch1')]);
    store.setDeviceStatus('mixer', 'unknown_warning', 'Firmware is out of date');
    expect(store.get(CH1)?.availability).toEqual({ online: true });
    expect(store.deviceStatus('mixer')).toEqual({
      status: 'unknown_warning',
      message: 'Firmware is out of date',
    });
    store.setDeviceStatus('mixer', 'unknown_error', 'Crashed');
    expect(store.get(CH1)?.availability.online).toBe(false);
  });

  it('stores valid state, emits it once, and ignores repeats', () => {
    store.setDeviceEntities('mixer', [channel('ch1')]);
    events.length = 0;

    expect(store.updateState('mixer', 'ch1', 'mute', { muted: true })).toBe(true);
    expect(store.updateState('mixer', 'ch1', 'mute', { muted: true })).toBe(true);
    expect(events).toEqual([
      { type: 'state', entityId: CH1, capability: 'mute', state: { muted: true } },
    ]);
    expect(store.get(CH1)?.state).toEqual({ mute: { muted: true } });
  });

  it('rejects invalid state, unknown entities and capabilities the entity lacks', () => {
    store.setDeviceEntities('mixer', [channel('ch1')]);
    events.length = 0;

    expect(store.updateState('mixer', 'ch1', 'level', { value: 2 })).toBe(false);
    expect(store.updateState('mixer', 'ch9', 'mute', { muted: true })).toBe(false);
    expect(store.updateState('mixer', 'ch1', 'power', { state: 'on' })).toBe(false);
    expect(store.updateState('mixer', 'ch1', 'trigger', {})).toBe(false);
    expect(events).toEqual([]);
  });

  it('skips invalid entity definitions but keeps the valid ones', () => {
    store.setDeviceEntities('mixer', [
      channel('ch1'),
      { key: 'Bad Key', name: 'x' },
      channel('ch1'),
    ]);
    expect(store.snapshot('*').map((s) => s.definition.key)).toEqual(['ch1']);
  });

  it('keeps state across redefinition, dropping capabilities that went away', () => {
    store.setDeviceEntities('mixer', [channel('ch1'), channel('ch2')]);
    store.updateState('mixer', 'ch1', 'level', { value: 0.5 });
    store.updateState('mixer', 'ch1', 'mute', { muted: true });
    events.length = 0;

    store.setDeviceEntities('mixer', [
      { key: 'ch1', name: 'CH1', capabilities: { level: {} } },
      channel('ch3'),
    ]);

    expect(store.get(CH1)?.state).toEqual({ level: { value: 0.5 } });
    expect(store.get(CH2)).toBeUndefined();
    const event = events[0];
    expect(event?.type).toBe('entities');
    if (event?.type !== 'entities') return;
    expect(event.remove).toEqual([CH2]);
    expect(event.upsert.map((s) => s.definition.key)).toEqual(['ch1', 'ch3']);
  });

  it('does not emit when a device re-sends identical definitions', () => {
    store.setDeviceEntities('mixer', [channel('ch1')]);
    events.length = 0;
    store.setDeviceEntities('mixer', [channel('ch1')]);
    expect(events).toEqual([]);
  });

  it('lets a driver take a single entity offline', () => {
    store.setDeviceEntities('mixer', [channel('ch1'), channel('ch2')]);
    store.setDeviceStatus('mixer', 'ok');
    events.length = 0;

    store.setEntityAvailability('mixer', 'ch2', { online: false, reason: 'Not on this console' });
    expect(store.get(CH2)?.availability).toEqual({ online: false, reason: 'Not on this console' });
    expect(store.get(CH1)?.availability).toEqual({ online: true });

    store.setEntityAvailability('mixer', 'ch2', { online: true });
    expect(store.get(CH2)?.availability).toEqual({ online: true });
  });

  it('removes a device and its entities', () => {
    store.setDeviceEntities('mixer', [channel('ch1')]);
    store.setDeviceStatus('mixer', 'ok');
    events.length = 0;
    store.removeDevice('mixer');
    expect(store.snapshot('*')).toEqual([]);
    expect(store.deviceStatus('mixer')).toBeUndefined();
    expect(events).toEqual([{ type: 'entities', upsert: [], remove: [CH1] }]);
  });

  it('passes telemetry through without storing it, only for telemetry capabilities', () => {
    store.setDeviceEntities('mixer', [
      {
        key: 'ch1',
        name: 'CH1',
        capabilities: {
          meter: { channels: ['L', 'R'], unit: 'dBFS', range: { min: -60, max: 0 } },
        },
      },
    ]);
    events.length = 0;
    store.publishTelemetry('mixer', 'ch1', 'meter', [-12, -14]);
    store.publishTelemetry('mixer', 'ch1', 'meter', ['loud']);
    store.publishTelemetry('mixer', 'ch1', 'level', [0.5]);
    expect(events).toEqual([
      { type: 'telemetry', entityId: CH1, capability: 'meter', values: [-12, -14] },
    ]);
    expect(store.get(CH1)?.state).toEqual({});
  });

  it('returns copies so callers cannot change stored state', () => {
    store.setDeviceEntities('mixer', [channel('ch1')]);
    store.updateState('mixer', 'ch1', 'mute', { muted: false });
    const snapshot = store.get(CH1)!;
    snapshot.state.mute!.muted = true;
    expect(store.get(CH1)?.state.mute).toEqual({ muted: false });
  });

  it('keeps notifying other listeners when one throws', () => {
    const seen: string[] = [];
    store.subscribe(() => {
      throw new Error('boom');
    });
    store.subscribe((event) => seen.push(event.type));
    store.setDeviceStatus('mixer', 'ok');
    expect(seen).toEqual(['device-status']);
  });
});
