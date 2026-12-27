import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DriverError,
  defineDriver,
  type DriverContext,
  type DriverInstance,
  type BrowseResult,
  type DriverAsset,
  type EventSubscription,
  type LocalBrowseRequest,
  type LocalCommand,
} from '@enlighten/core';
import { DriverHost } from './host.ts';
import type { ChildMessage } from './ipc.ts';

/** A driver whose behaviour each test scripts. */
class ScriptedDriver implements DriverInstance {
  ctx: DriverContext;
  initCalls = 0;
  destroyCalls = 0;
  failInit: Error | undefined;
  onInit: (() => void) | undefined;
  onCommand: ((command: LocalCommand) => Promise<void>) | undefined;
  onBrowse: ((request: LocalBrowseRequest) => Promise<BrowseResult>) | undefined;
  onAsset: ((path: string) => Promise<DriverAsset>) | undefined;
  subscriptions: readonly EventSubscription[] | undefined;

  constructor(ctx: DriverContext) {
    this.ctx = ctx;
  }

  async init(): Promise<void> {
    this.initCalls++;
    this.onInit?.();
    if (this.failInit) throw this.failInit;
  }

  async destroy(): Promise<void> {
    this.destroyCalls++;
  }

  async handleCommand(command: LocalCommand): Promise<void> {
    await this.onCommand?.(command);
  }

  async handleBrowse(request: LocalBrowseRequest): Promise<BrowseResult> {
    if (!this.onBrowse) throw new DriverError('unsupported', 'no browse scripted');
    return this.onBrowse(request);
  }

  subscriptionsChanged(subscriptions: readonly EventSubscription[]): void {
    this.subscriptions = subscriptions;
  }

  async fetchAsset(path: string): Promise<DriverAsset> {
    if (!this.onAsset) throw new DriverError('not_found', 'no asset scripted');
    return this.onAsset(path);
  }
}

const MUTE: LocalCommand = { entity: 'ch1', capability: 'mute', action: 'toggle', params: {} };

describe('DriverHost', () => {
  let sent: ChildMessage[];
  let driver: ScriptedDriver;
  let host: DriverHost;

  const statuses = () =>
    sent.flatMap((m) =>
      m.t === 'status' ? [m.message ? `${m.status}: ${m.message}` : m.status] : [],
    );

  const start = () =>
    host.handle({ t: 'start', deviceId: 'dev1', driverEntry: 'x', config: { a: 1 }, secrets: {} });

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    host = new DriverHost({
      send: (m) => sent.push(m),
      load: async () =>
        defineDriver({
          manifest: { id: 'scripted', name: 'Scripted', version: '1', configFields: [] },
          create: (ctx) => {
            driver = new ScriptedDriver(ctx);
            return driver;
          },
        }),
      backoff: { initialMs: 1_000, maxMs: 8_000, jitter: 0 },
      stableAfterMs: 60_000,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports connecting, then ok once init resolves', async () => {
    await start();
    expect(statuses()).toEqual(['connecting', 'ok']);
    expect(host.phase).toBe('connected');
  });

  it("keeps a driver's own non-failure status after init", async () => {
    host = new DriverHost({
      send: (m) => sent.push(m),
      load: async () => ({
        manifest: { id: 'w', name: 'W', version: '1', configFields: [] },
        create: (ctx) => ({
          init: async () => ctx.updateStatus('unknown_warning', 'Firmware is old'),
          destroy: async () => {},
          handleCommand: async () => {},
        }),
      }),
    });
    await start();
    expect(statuses()).toEqual(['connecting', 'unknown_warning: Firmware is old']);
  });

  it('connects at once when its power comes on, then tries often, and logs less while off', async () => {
    host = new DriverHost({
      send: (m) => sent.push(m),
      load: async () => ({
        manifest: { id: 'f', name: 'F', version: '1', configFields: [] },
        create: (ctx) => {
          driver ??= new ScriptedDriver(ctx);
          driver.failInit = new Error('ECONNREFUSED');
          return driver;
        },
      }),
      backoff: { initialMs: 20_000, maxMs: 20_000, jitter: 0 },
    });
    driver = undefined as unknown as ScriptedDriver;
    await start();
    await host.handle({ t: 'power', on: false });
    sent = [];
    await vi.advanceTimersByTimeAsync(20_000);
    expect(driver.initCalls).toBe(2);
    expect(sent.flatMap((m) => (m.t === 'log' ? [m.level] : []))).toEqual(['debug', 'debug']);

    await host.handle({ t: 'power', on: true, startupMs: 10_000 });
    expect(driver.initCalls).toBe(3);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(driver.initCalls).toBe(5);
    driver.failInit = undefined;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(host.phase).toBe('connected');
  });

  it('retries a failing connection with growing backoff, then connects', async () => {
    host = new DriverHost({
      send: (m) => sent.push(m),
      load: async () => ({
        manifest: { id: 'f', name: 'F', version: '1', configFields: [] },
        create: (ctx) => {
          driver = new ScriptedDriver(ctx);
          driver.failInit = new Error('ECONNREFUSED');
          return driver;
        },
      }),
      backoff: { initialMs: 1_000, maxMs: 8_000, jitter: 0 },
    });
    await start();
    expect(driver.initCalls).toBe(1);
    expect(driver.destroyCalls).toBe(1);
    expect(statuses().at(-1)).toBe('connection_failure: ECONNREFUSED');

    await vi.advanceTimersByTimeAsync(999);
    expect(driver.initCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(driver.initCalls).toBe(2);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(driver.initCalls).toBe(3);

    driver.failInit = undefined;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(driver.initCalls).toBe(4);
    expect(host.phase).toBe('connected');
    expect(statuses().at(-1)).toBe('ok');
  });

  it('keeps a specific failure status the driver reported before init failed', async () => {
    host = new DriverHost({
      send: (m) => sent.push(m),
      load: async () => ({
        manifest: { id: 'a', name: 'A', version: '1', configFields: [] },
        create: (ctx) => ({
          init: async () => {
            ctx.updateStatus('authentication_failure');
            throw new Error('401');
          },
          destroy: async () => {},
          handleCommand: async () => {},
        }),
      }),
    });
    await start();
    expect(statuses().at(-1)).toBe('authentication_failure: 401');
  });

  it('does not let a warning stand for a connection that failed', async () => {
    host = new DriverHost({
      send: (m) => sent.push(m),
      load: async () => ({
        manifest: { id: 'a', name: 'A', version: '1', configFields: [] },
        create: (ctx) => ({
          init: async () => {
            ctx.updateStatus('unknown_warning', 'Refused');
            throw new Error('403');
          },
          destroy: async () => {},
          handleCommand: async () => {},
        }),
      }),
    });
    await start();
    expect(statuses()).toEqual(['connecting', 'connection_failure: 403']);
  });

  it('reconnects after the driver reports a lost connection', async () => {
    await start();
    driver.ctx.connectionLost('Socket closed');
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses().at(-1)).toBe('disconnected: Socket closed');
    expect(driver.destroyCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(driver.initCalls).toBe(2);
    expect(host.phase).toBe('connected');
  });

  it('resets backoff after a connection stayed up long enough', async () => {
    await start();
    // Two quick losses push the backoff to 2 s.
    driver.ctx.connectionLost('drop');
    await vi.advanceTimersByTimeAsync(1_000);
    driver.ctx.connectionLost('drop');
    await vi.advanceTimersByTimeAsync(1_999);
    expect(driver.initCalls).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(driver.initCalls).toBe(3);

    // A long, stable connection starts the backoff over at 1 s.
    await vi.advanceTimersByTimeAsync(60_000);
    driver.ctx.connectionLost('drop');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(driver.initCalls).toBe(4);
  });

  it('ignores connectionLost while not connected', async () => {
    await start();
    driver.ctx.connectionLost('first');
    driver.ctx.connectionLost('second');
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses().filter((s) => s.startsWith('disconnected'))).toEqual(['disconnected: first']);
  });

  it('runs commands only while connected and maps driver errors', async () => {
    await host.handle({ t: 'command', id: 1, command: MUTE });
    expect(sent.at(-1)).toMatchObject({
      t: 'command-result',
      id: 1,
      result: { ok: false, error: { code: 'unavailable' } },
    });

    await start();
    await host.handle({ t: 'command', id: 2, command: MUTE });
    expect(sent.at(-1)).toEqual({ t: 'command-result', id: 2, result: { ok: true } });

    driver.onCommand = async () => {
      throw new DriverError('device_error', 'NAK');
    };
    await host.handle({ t: 'command', id: 3, command: MUTE });
    expect(sent.at(-1)).toEqual({
      t: 'command-result',
      id: 3,
      result: { ok: false, error: { code: 'device_error', message: 'NAK' } },
    });

    driver.onCommand = async () => {
      throw new TypeError('oops');
    };
    await host.handle({ t: 'command', id: 4, command: MUTE });
    expect(sent.at(-1)).toMatchObject({
      result: { ok: false, error: { code: 'device_error', message: 'oops' } },
    });
  });

  it('answers browse requests and maps their errors', async () => {
    const request = { entity: 'library', path: null };
    await host.handle({ t: 'browse', id: 1, request });
    expect(sent.at(-1)).toMatchObject({
      t: 'browse-result',
      result: { ok: false, error: { code: 'unavailable' } },
    });

    await start();
    const answer: BrowseResult = { path: null, title: 'Library', items: [] };
    driver.onBrowse = async (r) => ({ ...answer, title: `${r.entity} top` });
    await host.handle({ t: 'browse', id: 2, request });
    expect(sent.at(-1)).toEqual({
      t: 'browse-result',
      id: 2,
      result: { ok: true, result: { ...answer, title: 'library top' } },
    });

    driver.onBrowse = async () => {
      throw new DriverError('not_found', 'Gone');
    };
    await host.handle({ t: 'browse', id: 3, request });
    expect(sent.at(-1)).toEqual({
      t: 'browse-result',
      id: 3,
      result: { ok: false, error: { code: 'not_found', message: 'Gone' } },
    });
  });

  it('sends assets as base64 and refuses oversized ones', async () => {
    await start();
    driver.onAsset = async (path) => ({
      contentType: 'image/png',
      data: new TextEncoder().encode(`png:${path}`),
    });
    await host.handle({ t: 'asset', id: 1, path: 'thumb/1' });
    expect(sent.at(-1)).toEqual({
      t: 'asset-result',
      id: 1,
      result: {
        ok: true,
        contentType: 'image/png',
        data: Buffer.from('png:thumb/1').toString('base64'),
      },
    });

    driver.onAsset = async () => ({
      contentType: 'image/png',
      data: new Uint8Array(9 * 1024 * 1024),
    });
    await host.handle({ t: 'asset', id: 2, path: 'big' });
    expect(sent.at(-1)).toMatchObject({ result: { ok: false, error: { code: 'device_error' } } });
  });

  it('reconnects with the new config when the driver has no configUpdated', async () => {
    await start();
    await host.handle({ t: 'config', config: { a: 2 }, secrets: {} });
    expect(driver.destroyCalls).toBe(1);
    expect(driver.initCalls).toBe(2);
    expect(host.phase).toBe('connected');
  });

  it('batches telemetry, keeping only the latest frame per entity', async () => {
    await start();
    sent.length = 0;
    driver.ctx.publishTelemetry('ch1', 'meter', [-20]);
    driver.ctx.publishTelemetry('ch1', 'meter', [-10]);
    driver.ctx.publishTelemetry('ch2', 'meter', [-30]);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(16);
    expect(sent).toEqual([
      {
        t: 'telemetry',
        frames: [
          { key: 'ch1', capability: 'meter', values: [-10] },
          { key: 'ch2', capability: 'meter', values: [-30] },
        ],
      },
    ]);
  });

  it('stops cleanly: cancels retries, destroys and drops later reports', async () => {
    await start();
    driver.ctx.connectionLost('drop');
    await vi.advanceTimersByTimeAsync(0);
    await host.handle({ t: 'stop' });
    expect(sent.at(-1)).toEqual({ t: 'stopped' });

    const count = sent.length;
    driver.ctx.updateState('ch1', 'mute', { muted: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(driver.initCalls).toBe(1);
    expect(sent.length).toBe(count);
  });

  it('reports a driver that fails to load without retrying', async () => {
    host = new DriverHost({
      send: (m) => sent.push(m),
      load: async () => {
        throw new Error('Cannot find module');
      },
    });
    await start();
    expect(host.phase).toBe('failed');
    expect(statuses()).toEqual(['unknown_error: Driver failed to load']);
  });

  describe('with a driver that manages its own connection', () => {
    beforeEach(() => {
      host = new DriverHost({
        send: (m) => sent.push(m),
        load: async () => ({
          manifest: {
            id: 'm',
            name: 'M',
            version: '1',
            configFields: [],
            managesConnection: true,
          },
          create: (ctx) => (driver = new ScriptedDriver(ctx)),
        }),
        backoff: { initialMs: 1_000, maxMs: 8_000, jitter: 0 },
      });
    });
    const command = async () => {
      await host.handle({ t: 'command', id: 1, command: MUTE });
      return sent.at(-1);
    };

    it('leaves the status to the driver, and refuses commands until it is connected', async () => {
      await start();
      expect(statuses()).toEqual(['connecting']);
      expect(await command()).toMatchObject({ result: { error: { code: 'unavailable' } } });

      driver.ctx.updateStatus('ok');
      expect(await command()).toMatchObject({ result: { ok: true } });

      driver.ctx.updateStatus('disconnected', 'Cable');
      expect(await command()).toMatchObject({ result: { error: { code: 'unavailable' } } });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(driver.initCalls).toBe(1);
      expect(driver.destroyCalls).toBe(0);
      expect(statuses().at(-1)).toBe('disconnected: Cable');

      driver.ctx.updateStatus('unknown_warning', 'Old firmware');
      expect(await command()).toMatchObject({ result: { ok: true } });
    });

    it('still retries when it fails to start, and keeps the reason on show', async () => {
      await start();
      driver.failInit = new Error('No such module');
      driver.destroy = async () => driver.ctx.updateStatus('disconnected');
      await host.handle({ t: 'config', config: {}, secrets: {} });
      expect(statuses().at(-1)).toBe('connection_failure: No such module');
      driver.failInit = undefined;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(statuses().at(-1)).toBe('connecting');
    });
  });

  it('answers pings', async () => {
    await host.handle({ t: 'ping' });
    expect(sent).toEqual([{ t: 'pong' }]);
  });

  describe('events', () => {
    const NOTE_60 = { type: 'noteOn', channel: 1, note: 60, velocity: 100, value: 100 } as const;
    const events = () => sent.filter((m) => m.t === 'event');
    const watching = (filters: Record<string, unknown>[]) =>
      host.handle({
        t: 'subscriptions',
        subscriptions: [{ key: 'midi', capability: 'midi', filters }],
      });

    it('passes on only the events a subscription wants, and tells the driver', async () => {
      // Subscriptions can arrive before the driver has connected.
      await watching([{ type: 'noteOn', note: 60 }]);
      await start();
      expect(driver.subscriptions).toEqual([
        { key: 'midi', capability: 'midi', filters: [{ type: 'noteOn', note: 60 }] },
      ]);

      driver.ctx.emitEvent('midi', 'midi', NOTE_60);
      driver.ctx.emitEvent('midi', 'midi', { ...NOTE_60, note: 61 });
      driver.ctx.emitEvent('other', 'midi', NOTE_60);
      expect(events()).toEqual([{ t: 'event', key: 'midi', capability: 'midi', event: NOTE_60 }]);

      await watching([]);
      expect(driver.subscriptions).toEqual([{ key: 'midi', capability: 'midi', filters: [] }]);
      driver.ctx.emitEvent('midi', 'midi', NOTE_60);
      expect(events()).toHaveLength(1);
    });

    it('drops events while not connected', async () => {
      await watching([{}]);
      await start();
      driver.ctx.connectionLost('gone');
      await vi.advanceTimersByTimeAsync(0);
      driver.ctx.emitEvent('midi', 'midi', NOTE_60);
      expect(events()).toEqual([]);
    });

    it('limits how many events a second leave the process', async () => {
      await watching([{}]);
      await start();
      for (let i = 0; i < 250; i++) driver.ctx.emitEvent('midi', 'midi', NOTE_60);
      expect(events()).toHaveLength(200);
      await vi.advanceTimersByTimeAsync(1_000);
      driver.ctx.emitEvent('midi', 'midi', NOTE_60);
      expect(events()).toHaveLength(201);
      expect(sent).toContainEqual({
        t: 'log',
        level: 'warn',
        message: 'Dropped 50 events: over 200/s',
      });
    });
  });
});
