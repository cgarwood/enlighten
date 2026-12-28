import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandOrigin, EntityId } from '@enlighten/core';
import { silentLogger } from '../logger.ts';
import { StateStore } from '../state/store.ts';
import { PanelLocks, type PanelLockConfig } from './panel-locks.ts';

const id = (key: string) => `demo/main/dev/${key}` as EntityId;
const BY_LOCK = { entity: 'dev/lock', is: true };

let store: StateStore;
let locks: PanelLocks;
let settings: Map<string, PanelLockConfig>;
let saved: unknown;

function start() {
  locks = new PanelLocks({
    store,
    settings: () => settings,
    resolve: (ref) => id(ref.split('/')[1]!),
    emergencyEntities: () => new Set([id('house')]),
    load: () => saved,
    save: (value) => (saved = JSON.parse(JSON.stringify(value))),
    log: silentLogger,
  });
}
function connect() {
  store.setDeviceEntities('dev', [
    { key: 'lock', name: 'Lock', capabilities: { switch: {} } },
    { key: 'mode', name: 'Mode', capabilities: { 'source-select': {} } },
    { key: 'house', name: 'House lights', capabilities: { switch: {} } },
  ]);
  store.setDeviceStatus('dev', 'ok');
}
const turn = (on: boolean) => store.updateState('dev', 'lock', 'switch', { on });
const locked = (panel: string) => locks.stateFor({ kind: 'panel', id: panel, name: panel }).locked;
const send = (kind: 'panel' | 'user', actor: string, key = 'lock') =>
  locks.check({ entityId: id(key), capability: 'switch', action: 'set', params: { on: false } }, {
    kind: 'client',
    connectionId: 'c',
    actor: { kind, id: actor, name: actor },
  } as CommandOrigin);

beforeEach(() => {
  vi.useFakeTimers();
  saved = undefined;
  store = new StateStore({ site: 'demo', room: 'main' }, silentLogger);
  settings = new Map([
    ['east', { when: BY_LOCK, pin: '2468', relockMinutes: 15 }],
    ['west', { when: BY_LOCK, relockMinutes: 15 }],
    ['booth', { when: null, pin: '1111', relockMinutes: 15 }],
  ]);
  connect();
  turn(false);
  start();
});
afterEach(() => {
  locks.close();
  vi.useRealTimers();
});

describe('panel locks', () => {
  it('lock the panels that go by an entity, and only those', () => {
    turn(true);
    expect(['east', 'west', 'booth', 'unset'].map(locked)).toEqual([true, true, false, false]);
    turn(false);
    expect(locked('east')).toBe(false);
  });

  it('refuse a locked panel’s commands, but not its emergency button’s, nor a person’s', () => {
    turn(true);
    expect(send('panel', 'east')).toMatchObject({ error: { code: 'locked' } });
    expect(send('panel', 'east', 'house')).toBeUndefined();
    expect(send('panel', 'booth')).toBeUndefined();
    expect(send('user', 'tom')).toBeUndefined();
    expect(locks.check({} as never, { kind: 'automation', automationId: 'x' })).toBeUndefined();
  });

  it('go by a choice too', () => {
    settings.set('west', { when: { entity: 'dev/mode', is: 'live' }, relockMinutes: 15 });
    const options = ['live', 'open'].map((o) => ({ id: o, label: o }));
    store.updateState('dev', 'mode', 'source-select', { selected: 'live', options });
    locks.refresh();
    expect(locked('west')).toBe(true);
    store.updateState('dev', 'mode', 'source-select', { selected: 'open', options });
    expect(locked('west')).toBe(false);
  });

  it('open one panel for a while with its PIN, leaving what locked it alone', () => {
    turn(true);
    expect(locks.unlock('east', '1357')).toBe(false);
    expect(locks.unlock('west', '2468')).toBeUndefined();
    expect(locked('east')).toBe(true);
    expect(locks.unlock('east', '2468')).toBe(true);
    expect([locked('east'), locked('west')]).toEqual([false, true]);
    expect(store.get(id('lock'))?.state.switch).toEqual({ on: true });

    vi.advanceTimersByTime(14 * 60_000);
    expect(locked('east')).toBe(false);
    const changed = vi.fn();
    locks.on('changed', changed);
    vi.advanceTimersByTime(60_000);
    expect(locked('east')).toBe(true);
    expect(changed).toHaveBeenCalledOnce();
  });

  it('lock an opened panel again the next time, or when asked', () => {
    turn(true);
    locks.unlock('east', '2468');
    turn(false);
    turn(true);
    expect(locked('east')).toBe(true);
    locks.unlock('east', '2468');
    locks.lockAgain('east');
    expect(locked('east')).toBe(true);
  });

  it('can stay open until the next time', () => {
    settings.set('east', { when: BY_LOCK, pin: '2468', relockMinutes: null });
    locks.refresh();
    turn(true);
    locks.unlock('east', '2468');
    vi.advanceTimersByTime(48 * 3600_000);
    expect(locks.info('east')).toMatchObject({ locked: false, openUntil: null });
    turn(false);
    turn(true);
    expect(locked('east')).toBe(true);
  });

  it('stay as they were while what locks them can’t be read, across a restart too', () => {
    turn(true);
    locks.unlock('east', '2468');
    locks.close();
    store = new StateStore({ site: 'demo', room: 'main' }, silentLogger);
    start();
    expect([locked('east'), locked('west')]).toEqual([false, true]);
    expect(locks.info('west')).toMatchObject({ locked: true, unreadable: true });
    // The PIN's time goes on.
    vi.advanceTimersByTime(15 * 60_000);
    expect(locked('east')).toBe(true);
    connect();
    turn(false);
    expect([locked('east'), locked('west')]).toEqual([false, false]);
    expect(locks.info('west')).not.toHaveProperty('unreadable');
  });

  it('follow a changed setting at once, and never tell the PIN', () => {
    turn(true);
    settings.set('west', { when: null, relockMinutes: 15 });
    locks.refresh();
    expect(locked('west')).toBe(false);
    expect(locks.info('unset')).toBeUndefined();
    const told = [locks.info('east'), locks.stateFor({ kind: 'panel', id: 'east', name: 'e' })];
    expect(told).toMatchObject([{ hasPin: true }, { pinLength: 4 }]);
    expect(JSON.stringify([told, saved])).not.toContain('2468');
    expect(locks.usedBy('dev', 'lock')).toEqual(['east']);
  });
});
