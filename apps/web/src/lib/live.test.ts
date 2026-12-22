import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Live from './live.ts';

/** A socket the test plays the server on. `dead` ones swallow everything, like lost Wi-Fi. */
class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  static get last() {
    return FakeSocket.all.at(-1)!;
  }
  readyState = 0;
  dead = false;
  closeCalled = false;
  sent: { type: string; id?: string; entities?: unknown }[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;

  constructor() {
    FakeSocket.all.push(this);
  }
  /** Accept the connection and greet, as the server does. */
  accept(configVersion = 'run-1') {
    this.readyState = 1;
    this.onopen?.();
    const site = { id: 's', name: 'S' };
    this.receive({ type: 'welcome', protocol: 1, serverTime: 0, site, room: site, configVersion });
  }
  receive(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  send(data: string) {
    const message = JSON.parse(data) as (typeof this.sent)[number];
    this.sent.push(message);
    if (message.type === 'ping' && !this.dead) {
      this.receive({ type: 'pong', id: message.id, serverTime: Date.now() });
    }
  }
  /** Like a browser on a dead network: the close event doesn't come. */
  close() {
    this.closeCalled = true;
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const entity = (id: string) => ({
  definition: { id, key: id, deviceId: 'd', name: id, capabilities: { mute: {} } },
  state: { mute: { muted: false } },
  availability: { online: true },
});

describe('the live connection', () => {
  let live: typeof Live;
  let page: EventTarget & { visibilityState: string };
  let win: EventTarget;

  beforeEach(async () => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    win = Object.assign(new EventTarget(), {
      location: { href: 'http://panel.test/' },
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: number) => clearTimeout(id),
      setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
      clearInterval: (id: number) => clearInterval(id),
    });
    page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    // Before the stubs: Vue looks for a real document as it loads.
    vi.resetModules();
    live = await import('./live.ts');
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', page);
    vi.stubGlobal('WebSocket', FakeSocket);
    live.connect();
  });
  afterEach(() => {
    live.disconnect();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('stays on a connection that answers', () => {
    FakeSocket.last.accept();
    vi.advanceTimersByTime(10 * 60_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(live.live.connection).toBe('connected');
  });

  it('replaces a connection that goes silent without closing, within 18 seconds', () => {
    FakeSocket.last.accept();
    const old = FakeSocket.last;
    vi.advanceTimersByTime(10_001);
    old.dead = true;
    vi.advanceTimersByTime(18_000);
    expect(old.closeCalled).toBe(true);
    expect(live.live.connection).toBe('disconnected');
    vi.advanceTimersByTime(500);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.last.accept();
    expect(live.live.connection).toBe('connected');

    // Whatever still arrives on the old one is ignored.
    old.receive({ type: 'entities', upsert: [entity('ghost')], remove: [] });
    old.drop();
    expect(live.live.entities.has('ghost')).toBe(false);
    expect(live.live.connection).toBe('connected');
  });

  it('counts anything the server says as a sign of life', () => {
    FakeSocket.last.accept();
    FakeSocket.last.dead = true;
    for (let s = 0; s < 60; s += 5) {
      vi.advanceTimersByTime(5_000);
      FakeSocket.last.receive({ type: 'telemetry', frames: [] });
    }
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('checks at once when the tablet wakes', () => {
    FakeSocket.last.accept();
    FakeSocket.last.dead = true;
    page.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(3_001);
    expect(live.live.connection).toBe('disconnected');
    // And doesn't wait out the pause before the next attempt when the network returns.
    win.dispatchEvent(new Event('online'));
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('asks again instead of giving up when its timers slept', () => {
    FakeSocket.last.accept();
    FakeSocket.last.dead = true;
    page.dispatchEvent(new Event('visibilitychange'));
    // Asleep for an hour: the clock moves on but no timer runs.
    vi.setSystemTime(Date.now() + 3_600_000);
    FakeSocket.last.dead = false;
    vi.advanceTimersByTime(3_001);
    expect(FakeSocket.all).toHaveLength(1);
    expect(live.live.connection).toBe('connected');
  });

  it('gives up on a connection attempt that hangs, saying so all along', () => {
    FakeSocket.last.accept();
    FakeSocket.last.drop();
    vi.advanceTimersByTime(501);
    expect(FakeSocket.all).toHaveLength(2);
    expect(live.live.connection).toBe('disconnected');
    vi.advanceTimersByTime(8_000 + 1_001);
    expect(FakeSocket.all).toHaveLength(3);
  });

  it('drops entities that were deleted meanwhile, and only those', () => {
    FakeSocket.last.accept();
    live.subscribe(['a', 'b']);
    live.subscribe(['c']);
    FakeSocket.last.receive({ type: 'snapshot', entities: [entity('a'), entity('b')] });
    expect([...live.live.entities.keys()]).toEqual(['a', 'b']);
    FakeSocket.last.receive({ type: 'snapshot', entities: [entity('c')] });
    expect([...live.live.entities.keys()]).toEqual(['a', 'b', 'c']);

    FakeSocket.last.drop();
    vi.advanceTimersByTime(501);
    FakeSocket.last.accept();
    FakeSocket.last.receive({ type: 'snapshot', entities: [entity('a'), entity('c')] });
    expect([...live.live.entities.keys()]).toEqual(['a', 'c']);
  });

  it('fails a command at once when there is no connection to send it on', () => {
    FakeSocket.last.accept();
    FakeSocket.last.drop();
    const id = live.sendCommand({
      entityId: 's/r/d/a',
      capability: 'mute',
      action: 'set',
      params: { muted: true },
    });
    expect(live.pendingFor('s/r/d/a', 'mute')).toBeUndefined();
    expect(live.failureFor('s/r/d/a', 'mute')).toMatchObject({
      commandId: id,
      message: 'Not connected to the server',
    });
  });

  it('refetches dashboards after a reconnect only if they changed', () => {
    const reconnect = (version: string) => {
      FakeSocket.last.drop();
      vi.advanceTimersByTime(501);
      FakeSocket.last.accept(version);
    };
    FakeSocket.last.accept('run-1');
    expect(live.live.dashboardsVersion).toBe(0);
    reconnect('run-1');
    expect(live.live.dashboardsVersion).toBe(0);
    reconnect('run-2');
    expect(live.live.dashboardsVersion).toBe(1);
    FakeSocket.last.receive({ type: 'dashboards-changed', configVersion: 'run-3' });
    expect(live.live.dashboardsVersion).toBe(2);
    reconnect('run-3');
    expect(live.live.dashboardsVersion).toBe(2);
  });
});
