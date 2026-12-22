/** The Roku driver against a fake ECP server (see fake-roku.ts for what it can't prove). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DriverError,
  validateLocalEntityDefinition,
  type DriverContext,
  type DriverInstance,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import { createRokuDriver } from '../src/index.ts';
import { FakeRoku } from './fake-roku.ts';

function recordingContext() {
  const record = {
    entities: [] as LocalEntityDefinition[],
    state: new Map<string, unknown>(),
    lost: [] as string[],
    statuses: [] as string[],
  };
  const ctx: DriverContext = {
    deviceId: 'lobby-tv',
    log: () => {},
    updateStatus: (status) => record.statuses.push(status),
    setEntities: (entities) => (record.entities = entities),
    updateState: (key, capability, state) => record.state.set(`${key}.${capability}`, state),
    setEntityAvailability: () => {},
    publishTelemetry: () => {},
    emitEvent: () => {},
    connectionLost: (reason) => record.lost.push(reason),
  };
  return { ctx, record };
}

const command = (entity: string, capability: string, action: string, params = {}) =>
  ({ entity, capability, action, params }) as LocalCommand;

async function until(check: () => boolean, ms = 3_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('Roku driver', () => {
  let roku: FakeRoku;
  let port: string;
  let driver: DriverInstance | undefined;

  const start = async (config: Record<string, unknown> = {}) => {
    const { ctx, record } = recordingContext();
    driver = createRokuDriver(ctx, { burstPollMs: 30, requestTimeoutMs: 300, keyGapMs: 1 });
    await driver.init({ host: '127.0.0.1', port: Number(port), pollInterval: 60, ...config }, {});
    return record;
  };

  beforeEach(async () => {
    roku = new FakeRoku();
    port = await roku.start();
  });

  afterEach(async () => {
    await driver?.destroy();
    driver = undefined;
    await roku.stop();
  });

  it('lays a Roku TV out as the shared TV entities', async () => {
    const record = await start();
    expect(record.entities.map((e) => e.key)).toEqual(['tv', 'apps']);
    for (const entity of record.entities)
      expect(validateLocalEntityDefinition(entity).ok).toBe(true);
    const tv = record.entities[0]!;
    expect(Object.keys(tv.capabilities)).toEqual(['power', 'source-select', 'remote']);
    // The simulator's roku profile offers the same list: change both together.
    expect(tv.capabilities.remote?.keys).toEqual([
      'power',
      'power-on',
      'power-off',
      'home',
      'back',
      'info',
      'search',
      'up',
      'down',
      'left',
      'right',
      'select',
      'enter',
      'backspace',
      'play-pause',
      'rewind',
      'fast-forward',
      'replay',
      'volume-up',
      'volume-down',
      'mute',
      'channel-up',
      'channel-down',
      'find-remote',
    ]);

    expect(record.state.get('tv.power')).toEqual({ state: 'on' });
    expect(record.state.get('tv.source-select')).toEqual({
      selected: 'hdmi1',
      options: [
        { id: 'hdmi1', label: 'ProPresenter' },
        { id: 'hdmi2', label: 'HDMI 2' },
        { id: 'av1', label: 'AV' },
        { id: 'tuner', label: 'Live TV' },
        { id: 'hdmi5', label: 'Lobby feed' },
      ],
    });
    expect(record.state.get('apps.source-select')).toEqual({
      selected: null,
      options: [
        { id: 'home', label: 'Home' },
        { id: '12', label: 'Netflix' },
        { id: '837', label: 'YouTube & Kids' },
      ],
    });
  });

  it('powers on and off with the power keys and reports what the TV then says', async () => {
    roku.powerMode = 'DisplayOff';
    const record = await start();
    expect(record.state.get('tv.power')).toEqual({ state: 'off' });
    // Nothing is selected while the TV is off.
    expect(record.state.get('tv.source-select')).toMatchObject({ selected: null });

    await driver!.handleCommand(command('tv', 'power', 'set', { state: 'on' }));
    expect(roku.posts).toEqual(['/keypress/PowerOn']);
    await until(() => (record.state.get('tv.power') as { state: string }).state === 'on');
    expect(record.state.get('tv.source-select')).toMatchObject({ selected: 'hdmi1' });

    await driver!.handleCommand(command('tv', 'power', 'toggle'));
    expect(roku.posts.at(-1)).toBe('/keypress/PowerOff');
    await until(() => (record.state.get('tv.power') as { state: string }).state === 'off');
  });

  it('selects inputs with their keys where Roku has one, otherwise by launching them', async () => {
    const record = await start();
    await driver!.handleCommand(command('tv', 'source-select', 'select', { option: 'tuner' }));
    await driver!.handleCommand(command('tv', 'source-select', 'select', { option: 'hdmi5' }));
    expect(roku.posts).toEqual(['/keypress/InputTuner', '/launch/tvinput.hdmi5']);
    await until(
      () => (record.state.get('tv.source-select') as { selected: string }).selected === 'hdmi5',
    );

    await expect(
      driver!.handleCommand(command('tv', 'source-select', 'select', { option: 'hdmi9' })),
    ).rejects.toMatchObject({ code: 'invalid_params' });
  });

  it('launches apps, goes home, and shows which app is on screen', async () => {
    const record = await start();
    await driver!.handleCommand(command('apps', 'source-select', 'select', { option: '837' }));
    expect(roku.posts).toEqual(['/launch/837']);
    await until(
      () => (record.state.get('apps.source-select') as { selected: string }).selected === '837',
    );
    // An app is on screen, so no input is.
    expect(record.state.get('tv.source-select')).toMatchObject({ selected: null });

    roku.screensaver = true;
    await driver!.handleCommand(command('apps', 'source-select', 'select', { option: 'home' }));
    expect(roku.posts.at(-1)).toBe('/keypress/Home');
    await until(
      () => (record.state.get('apps.source-select') as { selected: string }).selected === 'home',
    );

    await expect(
      driver!.handleCommand(command('apps', 'source-select', 'select', { option: '999' })),
    ).rejects.toMatchObject({ code: 'invalid_params' });
  });

  it('presses remote keys by their shared names, repeating when asked', async () => {
    await start();
    await driver!.handleCommand(command('tv', 'remote', 'press', { key: 'volume-up', repeat: 3 }));
    await driver!.handleCommand(command('tv', 'remote', 'press', { key: 'play-pause' }));
    expect(roku.posts).toEqual([
      '/keypress/VolumeUp',
      '/keypress/VolumeUp',
      '/keypress/VolumeUp',
      '/keypress/Play',
    ]);
    await expect(
      driver!.handleCommand(command('tv', 'remote', 'press', { key: 'guide' })),
    ).rejects.toMatchObject({ code: 'invalid_params' });
  });

  it('explains the network access setting when the Roku refuses commands', async () => {
    const record = await start();
    roku.forbidCommands = true;
    const failure = driver!.handleCommand(command('tv', 'remote', 'press', { key: 'home' }));
    await expect(failure).rejects.toBeInstanceOf(DriverError);
    await expect(failure).rejects.toThrow(/Control by mobile apps/);
    expect(record.statuses).toContain('unknown_warning');
  });

  it('clears the warning once a command works, not when only polling does', async () => {
    const record = await start({ pollInterval: 1 });
    roku.forbidCommands = true;
    const home = command('tv', 'remote', 'press', { key: 'home' });
    await expect(driver!.handleCommand(home)).rejects.toThrow();
    const polls = roku.queries;
    await until(() => roku.queries > polls + 2);
    expect(record.statuses.at(-1)).toBe('unknown_warning');

    roku.forbidCommands = false;
    await driver!.handleCommand(home);
    expect(record.statuses.at(-1)).toBe('ok');
  });

  it('gives a streaming player only a remote and apps', async () => {
    roku.isTv = false;
    const record = await start();
    expect(record.entities.map((e) => [e.key, e.name, Object.keys(e.capabilities)])).toEqual([
      ['tv', 'Roku', ['remote']],
      ['apps', 'Apps', ['source-select']],
    ]);
    expect(record.entities[0]!.capabilities.remote?.keys).not.toContain('power-on');
    await expect(
      driver!.handleCommand(command('tv', 'remote', 'press', { key: 'volume-up' })),
    ).rejects.toMatchObject({ code: 'invalid_params' });
  });

  it('leaves out the apps entity when the admin turns it off', async () => {
    const record = await start({ apps: false });
    expect(record.entities.map((e) => e.key)).toEqual(['tv']);
    await expect(
      driver!.handleCommand(command('apps', 'source-select', 'select', { option: '12' })),
    ).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('fails to connect to a TV that does not answer', async () => {
    roku.silent = true;
    await expect(start()).rejects.toMatchObject({ code: 'timeout' });
  });

  it('asks for a reconnect after two missed polls in a row', async () => {
    const record = await start({ pollInterval: 1 });
    roku.silent = true;
    await until(() => record.lost.length > 0, 5_000);
    expect(record.lost[0]).toMatch(/stopped answering/);
  });
});
