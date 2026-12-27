import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PowerMonitor, powerLoop, type PowerHint, type PowerSettings } from './power-monitor.ts';
import { StateStore } from './store.ts';

const settings = (more: Partial<PowerSettings> = {}): PowerSettings => ({
  poweredBy: [],
  startupSeconds: 60,
  mayBeOff: false,
  ...more,
});

describe('telling a device that is off from one with a problem', () => {
  let store: StateStore;
  let monitor: PowerMonitor;
  let hints: [string, PowerHint][];

  const outlet = (on: boolean, device = 'rack') =>
    store.updateState(device, 'outlet', 'switch', { on });
  const addSource = (device: string, name: string) => {
    store.setDeviceEntities(device, [{ key: 'outlet', name, capabilities: { switch: {} } }]);
    store.setDeviceStatus(device, 'ok');
  };
  const condition = (id = 'board') => store.deviceHealth(id)?.condition;
  const reason = () => store.get('demo/main/board/ch1')?.availability.reason;
  const lose = (id = 'board') => store.setDeviceStatus(id, 'connection_failure', 'timed out');

  beforeEach(() => {
    vi.useFakeTimers();
    hints = [];
    store = new StateStore({ site: 'demo', room: 'main' });
    monitor = new PowerMonitor({ store, onPower: (id, hint) => hints.push([id, hint]) });
    monitor.configure(new Map([['board', settings({ poweredBy: ['rack/outlet'] })]]));
    addSource('rack', 'Rack power');
    store.setDeviceEntities('board', [{ key: 'ch1', name: 'Ch 1', capabilities: { mute: {} } }]);
  });
  afterEach(() => {
    monitor.close();
    vi.useRealTimers();
  });

  it('is off while its outlet is, with the reason on its entities', () => {
    outlet(false);
    lose();
    expect(condition()).toBe('off');
    expect(reason()).toBe('Off: Rack power');
    // Still off while the driver tries again.
    store.setDeviceStatus('board', 'connecting');
    expect(condition()).toBe('off');
  });

  it('believes a connection over the outlet', () => {
    outlet(false);
    store.setDeviceStatus('board', 'ok');
    expect(condition()).toBe('online');
    expect(store.get('demo/main/board/ch1')?.availability).toEqual({ online: true });
  });

  it('starts up when power comes on, and has a problem if that takes too long', () => {
    outlet(false);
    lose();
    outlet(true);
    expect(condition()).toBe('starting');
    expect(reason()).toBe('Starting up');
    vi.advanceTimersByTime(59_000);
    lose();
    expect(condition()).toBe('starting');
    vi.advanceTimersByTime(1_000);
    expect(condition()).toBe('problem');
    expect(reason()).toBe('timed out');
    expect(hints).toEqual([
      ['board', { on: false }],
      ['board', { on: true, startupMs: 60_000 }],
    ]);
  });

  it('waits a moment for the outlet to say it is off before calling it a problem', () => {
    outlet(true);
    store.setDeviceStatus('board', 'ok');
    vi.advanceTimersByTime(120_000);
    store.setDeviceStatus('board', 'disconnected', 'gone');
    expect(condition()).toBe('connecting');
    vi.advanceTimersByTime(3_000);
    outlet(false);
    expect(condition()).toBe('off');

    outlet(true);
    store.setDeviceStatus('board', 'ok');
    vi.advanceTimersByTime(120_000);
    store.setDeviceStatus('board', 'disconnected', 'gone');
    vi.advanceTimersByTime(10_000);
    expect(condition()).toBe('problem');
  });

  it('is part of the problem of what powers it', () => {
    outlet(true);
    vi.advanceTimersByTime(120_000);
    lose('rack');
    lose();
    expect(store.deviceHealth('board')).toEqual({
      condition: 'problem',
      conditionReason: 'What powers it can’t be reached: Rack power',
      behind: 'rack',
    });
  });

  it('follows a chain, and says which one is off', () => {
    monitor.configure(
      new Map([
        ['board', settings({ poweredBy: ['rack/outlet'] })],
        ['rack', settings({ poweredBy: ['wall/outlet'] })],
      ]),
    );
    addSource('wall', 'Wall plug');
    outlet(true, 'wall');
    outlet(true);
    outlet(false, 'wall');
    lose('rack');
    lose();
    expect([condition('rack'), condition()]).toEqual(['off', 'off']);
    expect(reason()).toBe('Off: Wall plug');

    vi.advanceTimersByTime(600_000);
    outlet(true, 'wall');
    expect([condition('rack'), condition()]).toEqual(['starting', 'starting']);
    // Its own start-up time begins when the rack is there to power it.
    vi.advanceTimersByTime(50_000);
    store.setDeviceStatus('rack', 'ok');
    vi.advanceTimersByTime(50_000);
    expect(condition()).toBe('starting');
    vi.advanceTimersByTime(10_000);
    expect(condition()).toBe('problem');
  });

  it('is off when any of several sources is', () => {
    monitor.configure(
      new Map([['board', settings({ poweredBy: ['rack/outlet', 'wall/outlet'] })]]),
    );
    addSource('wall', 'Wall plug');
    outlet(true);
    outlet(false, 'wall');
    lose();
    expect(reason()).toBe('Off: Wall plug');
  });

  it('may be off without that being a problem, unless it answers and refuses', () => {
    monitor.configure(new Map([['board', settings({ mayBeOff: true })]]));
    store.setDeviceStatus('board', 'connecting');
    expect(condition()).toBe('connecting');
    lose();
    expect(condition()).toBe('maybe-off');
    expect(reason()).toBe('Off or unreachable');
    store.setDeviceStatus('board', 'authentication_failure');
    expect(condition()).toBe('problem');
  });

  it('with both, may be off applies once its power has been on long enough', () => {
    monitor.configure(
      new Map([['board', settings({ poweredBy: ['rack/outlet'], mayBeOff: true })]]),
    );
    outlet(true);
    lose();
    expect(condition()).toBe('starting');
    vi.advanceTimersByTime(60_000);
    expect(condition()).toBe('maybe-off');
  });

  it('shows wrong settings even while off, and judges plainly without a known source', () => {
    outlet(false);
    store.setDeviceStatus('board', 'bad_config');
    expect(condition()).toBe('problem');
    store.removeDevice('rack');
    lose();
    expect(condition()).toBe('problem');
  });

  it('keeps a problem while trying again, and applies new settings at once', () => {
    monitor.configure(new Map([['board', settings()]]));
    lose();
    store.setDeviceStatus('board', 'connecting');
    expect(condition()).toBe('problem');
    monitor.configure(new Map([['board', settings({ mayBeOff: true })]]));
    expect(condition()).toBe('maybe-off');
  });
});

it('finds devices that power each other', () => {
  expect(powerLoop(new Map([['a', ['b/x']]]))).toBeUndefined();
  const loop = new Map([
    ['a', ['b/x']],
    ['b', ['c/x']],
    ['c', ['b/y']],
  ]);
  expect(powerLoop(loop)).toEqual(['b', 'c']);
});
