/**
 * The driver with modules of both kinds, in real processes. The modules are ours but are built on
 * Bitfocus's own libraries, so the protocol is the real one. What they can't show is how the
 * hundreds of real modules behave.
 */
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateBrowseResult, type DriverInstance, type LocalCommand } from '@enlighten/core';
import { eventually, recordingContext, type DriverRecord } from '@enlighten/driver-kit/testing';
import { moduleDriver } from '../src/driver.ts';
import { installedModules, readModule } from '../src/manifest.ts';
import { FakeLamps } from './fake-lamps.ts';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));

describe.each(['lamps-v1', 'lamps-v2'])('a hosted module: %s', (id) => {
  let lamps: FakeLamps;
  let port: number;
  let record: DriverRecord;
  let driver: DriverInstance;

  beforeEach(async () => {
    lamps = new FakeLamps();
    port = await lamps.listen();
    const recording = recordingContext();
    record = recording.record;
    driver = moduleDriver(readModule(fixtures + id), [
      // What the two modules share.
      `--allow-fs-read=${fixtures}lamps.cjs`,
    ]).create(recording.ctx);
  });
  afterEach(async () => {
    await driver.destroy();
    await lamps.close();
  });

  const start = (extra = {}) =>
    driver.init({ host: '127.0.0.1', port, 'enlighten-variables': '*', ...extra }, {});
  const connected = () => eventually(() => expect(record.statuses.at(-1)).toBe('ok'));
  const run = (action: string, options?: Record<string, unknown>) =>
    driver.handleCommand({
      entity: 'module',
      capability: 'module',
      action: 'run',
      params: { action, ...(options ? { options } : {}) },
    } as LocalCommand);
  const value = (key: string) => (record.state.get(`${key}/sensor`) as { value: unknown })?.value;

  it('gives its settings form without connecting', async () => {
    const fields = await driver.getConfigFields!();
    // The 2.x library drops the second heading itself, as it repeats an id.
    expect(fields.map((f) => f.id).filter((f) => f !== 'info#4')).toEqual([
      'info',
      'bonjour',
      'host',
      'port',
      'enlighten-variables',
      'enlighten-feedbacks',
      'enlighten-kept',
    ]);
    expect(record.statuses).toEqual([]);
  });

  it('runs actions, and reports variables and feedbacks', async () => {
    await start({ 'enlighten-feedbacks': 'first = lamp_on lamp=1; second = lamp_on lamp=2' });
    await connected();
    await eventually(() => {
      expect(value('var.lamp_1')).toBe('off');
      expect(value('var.lamp_2')).toBe('on');
      expect(value('feedback.first')).toBe(false);
      expect(value('feedback.second')).toBe(true);
    });
    expect(record.entities.map((e) => `${e.key}: ${e.name}`)).toEqual([
      'module: Test Lamps ' + id.at(-1),
      'var.lamp_1: Lamp 1',
      'var.lamp_2: Lamp 2',
      'var.lamp_3: Lamp 3',
      'feedback.first: first',
      'feedback.second: second',
    ]);

    await run('set', { lamp: '1' });
    await eventually(() => {
      expect(lamps.lamps.get('1')).toBe('on');
      expect(value('var.lamp_1')).toBe('on');
      expect(value('feedback.first')).toBe(true);
    });
  });

  it('refuses what the module would misunderstand, and passes on its failures', async () => {
    await start();
    await connected();
    await expect(run('nope')).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(run('set', { lamp: 4 })).rejects.toThrow('one of: 1 (Lamp 1)');
    await expect(run('fail')).rejects.toMatchObject({
      code: 'device_error',
      message: expect.stringContaining('Lamp is broken') as string,
    });
  });

  it('keeps the module away from our files and environment', async () => {
    process.env.ENLIGHTEN_PASSWORD = 'secret';
    try {
      await start();
      await connected();
    } finally {
      delete process.env.ENLIGHTEN_PASSWORD;
    }
    await run('peek', { file: `${fixtures}${id}/main.js` });
    const ours = fileURLToPath(new URL('../../../package.json', import.meta.url));
    await expect(run('peek', { file: ours })).rejects.toThrow('restricted');
  });

  it('follows the module when it loses the device and finds it again', async () => {
    await start();
    await connected();
    lamps.disconnectAll();
    await eventually(() => expect(record.statuses).toContain('disconnected: Lamp box gone'));
    await connected();
    expect(record.lost).toEqual([]);
  });

  it('notices when the module dies, and can start it again', async () => {
    await start();
    await connected();
    await expect(run('crash')).rejects.toThrow('The module stopped (code 7)');
    expect(record.lost).toEqual(['The module stopped (code 7)']);
    await driver.destroy();
    await start();
    await connected();
  });

  it('has the module’s own changes to its settings saved, and gives them back', async () => {
    await start();
    await connected();
    await expect(run('paired')).rejects.toThrow('Not paired');
    await run('pair', { port });
    await eventually(() => expect(record.saved).toHaveLength(1));
    // The port is the same, so only the token is new.
    const [{ config, secrets }] = record.saved as [(typeof record.saved)[0]];
    expect(config).toEqual({});
    expect(Object.keys(secrets)).toEqual(['enlighten-kept']);

    await run('pair', { port });
    await driver.destroy();
    await driver.init({ host: '127.0.0.1', port }, secrets);
    await connected();
    await run('paired');
    expect(record.saved).toHaveLength(1);
  });

  it('lists what there is', async () => {
    await start();
    const browse = async (path: string | null) =>
      (await driver.handleBrowse!({ entity: 'module', path })).items.map(
        (i) => `${i.label}: ${i.detail}`,
      );
    expect(await browse(null)).toEqual(['Actions: 6', 'Feedbacks: 1', 'Variables: 3']);
    expect(await browse('actions')).toContain('set: Set a lamp');
    expect(await browse('actions/set')).toEqual([
      'lamp: Lamp: 1 (Lamp 1), 2 (Lamp 2), 3 (Lamp 3). Default: 1',
      'on: On: true or false. Default: true',
    ]);
    const { items } = await driver.handleBrowse!({ entity: 'module', path: 'actions/set' });
    expect(items[0]!.option).toEqual({
      type: 'dropdown',
      label: 'Lamp',
      default: 1,
      choices: [1, 2, 3].map((n) => ({ id: n, label: `Lamp ${n}` })),
    });
    expect(validateBrowseResult({ path: null, title: 'x', items }).ok).toBe(true);
    expect(await browse('variables')).toContain('Lamp_1: Lamp 1');
    await expect(browse('actions/nope')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('says what is wrong with a feedback it cannot watch', async () => {
    await start({ 'enlighten-feedbacks': 'a = nope; b = look; c = lamp_on lamp=9' });
    const reason = (name: string) => record.availability.get(`feedback.${name}`)?.reason;
    await eventually(() => {
      expect(reason('a')).toContain('no feedback “nope”');
      expect(reason('b')).toContain('how a button looks');
      expect(reason('c')).toContain('one of: 1 (Lamp 1)');
    });
    await driver.destroy();
    await expect(start({ 'enlighten-feedbacks': 'oops' })).rejects.toThrow("Can't read");
    expect(record.statuses.at(-1)).toBe('bad_config');
  });
});

describe('installedModules', () => {
  it('lists the usable ones and explains the rest', () => {
    const { modules, problems } = installedModules(fixtures);
    expect(modules.map((m) => [m.id, m.generation])).toEqual([
      ['lamps-v1', 1],
      ['lamps-v2', 2],
    ]);
    expect(problems).toEqual([]);
    expect(installedModules(fixtures + 'lamps-v1').problems).toEqual([
      'companion: It is not a Companion module: no companion/manifest.json',
    ]);
    expect(installedModules(fixtures + 'none')).toEqual({ modules: [], problems: [] });
  });
});
