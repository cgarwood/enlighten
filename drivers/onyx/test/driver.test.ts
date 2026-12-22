/**
 * The ONYX driver against a fake ONYX Manager and a fake ONYX telnet server (see fake-onyx.ts
 * for what a fake can't prove).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type {
  DriverContext,
  DriverInstance,
  LocalCommand,
  LocalEntityDefinition,
} from '@enlighten/core';
import { createOnyxDriver, type OnyxTimings } from '../src/index.ts';
import { FakeOnyx } from './fake-onyx.ts';

function recordingContext() {
  const record = {
    entities: [] as LocalEntityDefinition[],
    state: new Map<string, unknown>(),
    availability: new Map<string, unknown>(),
    statuses: [] as string[],
    lost: [] as string[],
  };
  const ctx: DriverContext = {
    deviceId: 'onyx',
    log: () => {},
    updateStatus: (status, message) =>
      record.statuses.push(message ? `${status}: ${message}` : status),
    setEntities: (entities) => (record.entities = entities),
    updateState: (key, capability, state) => record.state.set(`${key}/${capability}`, state),
    setEntityAvailability: (key, availability) => record.availability.set(key, availability),
    publishTelemetry: () => {},
    emitEvent: () => {},
    connectionLost: (reason) => record.lost.push(reason),
  };
  return { ctx, record };
}

async function eventually(check: () => void, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const cmd = (entity: string, capability: string, action: string, params = {}) =>
  ({ entity, capability, action, params }) as unknown as LocalCommand;

describe('ONYX driver', () => {
  let fake: FakeOnyx;
  let port: number;
  let driver: DriverInstance;
  let record: ReturnType<typeof recordingContext>['record'];

  const start = async (
    flavour: 'manager' | 'onyx',
    config: Record<string, unknown> = {},
    timings: Partial<OnyxTimings> = {},
  ) => {
    fake = new FakeOnyx(flavour);
    fake.cuelists.set(1, 'Walk-in');
    fake.cuelists.set(2, 'Worship');
    fake.cuelists.set(101, 'House');
    port = await fake.listen();
    const { ctx, record: r } = recordingContext();
    record = r;
    driver = createOnyxDriver({
      connectTimeoutMs: 1_000,
      bannerMs: 300,
      replyTimeoutMs: 200,
      quietMs: 30,
      fastPollMs: 20,
      pollMs: 50,
      fadeMs: 1_000,
      ...timings,
    }).create(ctx);
    await driver.init({ host: '127.0.0.1', port, cuelists: '', ...config }, {});
  };

  const on = (n: number) => (record.state.get(`cuelist-${n}/switch`) as { on: boolean }).on;

  afterEach(async () => {
    await driver?.destroy();
    await fake?.close();
  });

  describe('through ONYX Manager', () => {
    it('lists every cuelist Manager has, the release triggers and ONYX’s status', async () => {
      await start('manager');
      expect(record.entities.map((e) => [e.key, e.name, Object.keys(e.capabilities)])).toEqual([
        ['cuelist-1', 'Walk-in', ['switch', 'level', 'transport']],
        ['cuelist-2', 'Worship', ['switch', 'level', 'transport']],
        ['cuelist-101', 'House', ['switch', 'level', 'transport']],
        ['release-all', 'Release all cuelists', ['trigger']],
        ['release-all-dimmer-first', 'Release all cuelists, dimmers first', ['trigger']],
        ['release-all-and-overrides', 'Release all cuelists and overrides', ['trigger']],
        ['release-overrides', 'Release overrides', ['trigger']],
        ['clear-programmer', 'Clear programmer', ['trigger']],
        ['onyx', 'ONYX', ['status']],
      ]);
      expect(record.state.get('onyx/status')).toEqual({ value: 'Running', severity: 'ok' });
      expect(record.statuses).toEqual([]);
    });

    it('limits and renames cuelists from the config', async () => {
      await start('manager', { cuelists: '2; 101=House lights; 7' });
      expect(record.entities.filter((e) => e.key.startsWith('cuelist')).map((e) => e.name)).toEqual(
        ['Worship', 'Cuelist 7', 'House lights'],
      );
    });

    it('shows cuelists started on the console', async () => {
      await start('manager');
      expect(on(2)).toBe(false);
      fake.active.add(2);
      await eventually(() => expect(on(2)).toBe(true));
      expect(record.state.get('cuelist-2/transport')).toEqual({ state: 'playing' });
    });

    it('shows a go at once and holds it through the fade until Manager agrees', async () => {
      await start('manager');
      fake.fadeMs = 300;
      await driver.handleCommand(cmd('cuelist-1', 'switch', 'set', { on: true }));
      expect(fake.received).toContain('GQL 1');
      expect(on(1)).toBe(true);
      // Manager still says inactive during the fade; the hold keeps it on.
      await sleep(150);
      expect(fake.active.has(1)).toBe(false);
      expect(on(1)).toBe(true);
      await eventually(() => expect(fake.active.has(1)).toBe(true));
      await sleep(100);
      expect(on(1)).toBe(true);
    });

    it('goes back to what Manager reports when the fade allowance runs out', async () => {
      await start('manager', {}, { fadeMs: 200 });
      fake.fadeMs = 60_000; // ONYX never makes it active
      await driver.handleCommand(cmd('cuelist-1', 'switch', 'set', { on: true }));
      expect(on(1)).toBe(true);
      await eventually(() => expect(on(1)).toBe(false));
    });

    it('does not send a go to a cuelist that is already on', async () => {
      await start('manager');
      fake.active.add(1);
      await eventually(() => expect(on(1)).toBe(true));
      await driver.handleCommand(cmd('cuelist-1', 'switch', 'set', { on: true }));
      expect(fake.received).not.toContain('GQL 1');
    });

    it('toggles: release when on', async () => {
      await start('manager');
      fake.active.add(2);
      await eventually(() => expect(on(2)).toBe(true));
      fake.fadeMs = 300;
      await driver.handleCommand(cmd('cuelist-2', 'switch', 'toggle'));
      expect(fake.received).toContain('RQL 2');
      expect(on(2)).toBe(false);
      await sleep(150);
      expect(on(2)).toBe(false);
    });

    it('steps with go and pause/back', async () => {
      await start('manager');
      await driver.handleCommand(cmd('cuelist-1', 'transport', 'next'));
      await driver.handleCommand(cmd('cuelist-1', 'transport', 'previous'));
      expect(fake.received).toEqual(expect.arrayContaining(['GQL 1', 'PQL 1']));
    });

    it('sets a level and shows the one sent', async () => {
      await start('manager');
      await driver.handleCommand(cmd('cuelist-101', 'level', 'set', { value: 0.5 }));
      expect(fake.received).toContain('SetQLLevel 101,128');
      expect(record.state.get('cuelist-101/level')).toEqual({ value: 128 / 255 });
    });

    it('release all shows every cuelist off at once', async () => {
      await start('manager');
      fake.active.add(1).add(2);
      await eventually(() => expect([on(1), on(2)]).toEqual([true, true]));
      fake.fadeMs = 300;
      await driver.handleCommand(cmd('release-all', 'trigger', 'fire'));
      expect(fake.received).toContain('RAQL');
      expect([on(1), on(2)]).toEqual([false, false]);
    });

    it('reports a refused command', async () => {
      await start('manager');
      fake.silent = true;
      await expect(
        driver.handleCommand(cmd('release-overrides', 'trigger', 'fire')),
      ).rejects.toMatchObject({
        code: 'timeout',
      });
    });

    it('takes cuelists offline while ONYX is not running', async () => {
      await start('manager', {}, { runningEveryMs: 50 });
      fake.onyxRunning = false;
      await eventually(() =>
        expect(record.state.get('onyx/status')).toEqual({
          value: 'Not running',
          severity: 'error',
        }),
      );
      expect(record.availability.get('cuelist-1')).toEqual({
        online: false,
        reason: 'ONYX is not running',
      });
      await expect(
        driver.handleCommand(cmd('cuelist-1', 'switch', 'toggle')),
      ).rejects.toMatchObject({
        code: 'unavailable',
      });
      fake.onyxRunning = true;
      await eventually(() =>
        expect(record.availability.get('cuelist-1')).toEqual({ online: true }),
      );
    });

    it('picks up a cuelist added to the show', async () => {
      await start('manager');
      fake.cuelists.set(50, 'Christmas');
      fake.active.add(50);
      await eventually(() =>
        expect(record.entities.some((e) => e.key === 'cuelist-50')).toBe(true),
      );
      await eventually(() => expect(on(50)).toBe(true));
    });

    it('copes with replies missing their "."', async () => {
      await start('manager');
      fake.dropTerminator = true;
      fake.active.add(101);
      await eventually(() => expect(on(101)).toBe(true));
      await driver.handleCommand(cmd('cuelist-1', 'transport', 'previous'));
    });

    it('asks to reconnect when Manager stops answering or closes', async () => {
      await start('manager', {}, { staleMs: 300 });
      fake.silent = true;
      await eventually(() => expect(record.lost).toEqual(['ONYX Manager stopped answering']));
    });

    it('asks to reconnect when the connection closes', async () => {
      await start('manager');
      fake.disconnectAll();
      await eventually(() => expect(record.lost).toEqual(['ONYX closed the connection']));
      await expect(
        driver.handleCommand(cmd('release-all', 'trigger', 'fire')),
      ).rejects.toMatchObject({ code: 'unavailable' });
    });
  });

  describe('through ONYX’s own server', () => {
    it('warns that there is no feedback and controls only the listed cuelists', async () => {
      await start('onyx', { cuelists: '1=Walk-in; 2' });
      expect(record.statuses[0]).toMatch(
        /^unknown_warning: .*can't report which cuelists are active/,
      );
      expect(record.entities.map((e) => e.key)).toEqual([
        'cuelist-1',
        'cuelist-2',
        'release-all',
        'release-all-dimmer-first',
        'release-all-and-overrides',
        'release-overrides',
        'clear-programmer',
      ]);
      expect(record.entities[1]!.name).toBe('Cuelist 2');
    });

    it('sends commands and shows what it asked for', async () => {
      await start('onyx', { cuelists: '1-2' });
      await driver.handleCommand(cmd('cuelist-1', 'switch', 'set', { on: true }));
      await driver.handleCommand(cmd('cuelist-2', 'switch', 'toggle'));
      expect([on(1), on(2)]).toEqual([true, true]);
      await driver.handleCommand(cmd('release-all-dimmer-first', 'trigger', 'fire'));
      expect([on(1), on(2)]).toEqual([false, false]);
      await eventually(() => expect(fake.received).toEqual(['QLList', 'GQL 1', 'GQL 2', 'RAQLDF']));
    });

    it('remembers what it asked for when the connection drops', async () => {
      await start('onyx', { cuelists: '1-2' });
      await driver.handleCommand(cmd('cuelist-1', 'switch', 'set', { on: true }));
      await driver.destroy();
      // A console that is restarting refuses a few attempts first.
      const config = { host: '127.0.0.1', port, cuelists: '1-2' };
      await fake.close();
      await expect(driver.init(config, {})).rejects.toThrow();
      await driver.destroy();
      fake = new FakeOnyx('onyx');
      await fake.listen(port);
      await driver.init(config, {});
      expect([on(1), on(2)]).toEqual([true, false]);
      await driver.handleCommand(cmd('cuelist-1', 'switch', 'set', { on: true }));
      expect(fake.received).not.toContain('GQL 1');
    });

    it('says what to do when no cuelists are listed', async () => {
      await start('onyx');
      expect(record.statuses[0]).toMatch(/List cuelists in the config/);
    });
  });

  it('rejects a bad cuelist list', async () => {
    await expect(start('manager', { cuelists: 'all of them' })).rejects.toThrow(/Cuelists/);
    expect(record.statuses[0]).toMatch(/^bad_config/);
  });
});
