/** The Companion driver against a fake Companion. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DriverInstance, LocalCommand } from '@enlighten/core';
import { eventually, recordingContext } from '@enlighten/driver-kit/testing';
import { createCompanionDriver } from '../src/index.ts';
import { FakeCompanion } from './fake-companion.ts';

const png = (text: string) => Buffer.from(`not really a png: ${text}=`);
const atem = {
  id: 'abc',
  label: 'ATEM',
  moduleId: 'bmd-atem',
  enabled: true,
  status: { category: 'good', level: 'ok', message: null },
};

describe('Companion driver', () => {
  let fake: FakeCompanion;
  let ports: { port: number; satellitePort: number };
  let driver: DriverInstance;
  let record: ReturnType<typeof recordingContext>['record'];

  beforeEach(async () => {
    fake = new FakeCompanion();
    ports = await fake.start();
    const context = recordingContext();
    record = context.record;
    driver = createCompanionDriver(context.ctx, {
      requestTimeoutMs: 1_000,
      connectionsMs: 50,
      satelliteRetryMs: 50,
      holdMs: 150,
      faceMs: 30,
    });
  });
  afterEach(async () => {
    await driver.destroy();
    await fake.stop();
  });

  const start = (config: Record<string, string | number> = {}) =>
    driver.init({ host: '127.0.0.1', ...ports, pollInterval: 0.05, ...config }, {});
  const send = (entity: string, call: string, params: Record<string, unknown> = {}) => {
    const [capability, action] = call.split('.');
    return driver.handleCommand({ entity, capability, action, params } as LocalCommand);
  };
  const online = (key: string) => record.availability.get(key)?.online;

  it('presses, holds, turns and steps any button by its location', async () => {
    fake.buttons.set('3/1/2', { text: 'Go' });
    await start();
    const at = { page: 3, row: 1, column: 2 };
    await send('companion', 'companion.press', at);
    await send('companion', 'companion.down', at);
    await send('companion', 'companion.up', at);
    await send('companion', 'companion.rotate', { ...at, direction: 'left' });
    await send('companion', 'companion.setStep', { ...at, step: 2 });
    expect(fake.posts).toEqual(
      ['press', 'down', 'up', 'rotate-left', 'step?step=2'].map((a) => `/location/3/1/2/${a}`),
    );
    await expect(send('companion', 'companion.press', { ...at, page: 9 })).rejects.toThrow(
      'no button at 9/1/2',
    );
  });

  it('never lets a release overtake its press', async () => {
    fake.buttons.set('1/0/0', { text: 'Pan' });
    fake.downDelayMs = 100;
    await start();
    const at = { page: 1, row: 0, column: 0 };
    await Promise.all([
      send('companion', 'companion.down', at),
      send('companion', 'companion.up', at),
    ]);
    expect(fake.posts).toEqual(['/location/1/0/0/down', '/location/1/0/0/up']);
  });

  it('reads variables, follows them, and says which are missing', async () => {
    fake.variables.set('ATEM:pgm', 'Camera 1').set('custom:cue', 5);
    await start({ variables: 'ATEM:pgm, custom:cue, ATEM:gone' });
    expect(record.state.get('atem.pgm/sensor')).toEqual({ value: 'Camera 1' });
    expect(record.state.get('custom.cue/sensor')).toEqual({ value: 5 });
    expect(record.state.get('custom.cue/text')).toEqual({ value: '5' });
    expect(online('atem.gone')).toBe(false);

    fake.variables.set('ATEM:pgm', 'Camera 2').set('ATEM:gone', true);
    await eventually(() => {
      expect(record.state.get('atem.pgm/sensor')).toEqual({ value: 'Camera 2' });
      expect(record.state.get('atem.gone/sensor')).toEqual({ value: true });
      expect(online('atem.gone')).toBe(true);
    });
  });

  it('sets a custom variable, to empty text too, and confirms it at once', async () => {
    fake.variables.set('custom:cue', 'a');
    await start({ variables: 'custom:cue', pollInterval: 60 });
    await send('custom.cue', 'text.set', { value: 'Tom & "Jo"?' });
    expect(fake.variables.get('custom:cue')).toBe('Tom & "Jo"?');
    expect(record.state.get('custom.cue/text')).toEqual({ value: 'Tom & "Jo"?' });
    await send('custom.cue', 'text.set', { value: '' });
    expect(record.state.get('custom.cue/text')).toEqual({ value: '' });
  });

  it('shows the health of each connection and restarts one', async () => {
    fake.connections = [atem, { ...atem, id: 'x', label: 'off', enabled: false, status: null }];
    await start();
    expect(record.state.get('connection-atem/status')).toEqual({ value: 'OK', severity: 'ok' });
    expect(record.state.get('connection-off/status')).toEqual({
      value: 'Disabled',
      severity: 'ok',
    });

    fake.connections = [
      { ...atem, status: { category: 'error', level: 'x', message: 'Timed out' } },
    ];
    await eventually(() => {
      expect(record.state.get('connection-atem/status')).toEqual({
        value: 'Timed out',
        severity: 'error',
      });
      expect(record.entities.map((e) => e.key)).not.toContain('connection-off');
    });
    await send('connection-atem.restart', 'trigger.fire');
    expect(fake.posts).toEqual(['/connections/abc/restart']);
  });

  it('shows live buttons as Companion draws them', async () => {
    fake.buttons.set('1/0/2', {
      text: 'Émilie\n"live"',
      background: '#ff0000',
      png: png('one'),
    });
    await start({ buttons: '1/0/2' });
    type Face = { image: string };
    await eventually(() =>
      expect(record.state.get('button-1-0-2/button')).toMatchObject({
        text: 'Émilie\n"live"',
        color: '#ffffff',
        background: '#ff0000',
        pressed: false,
      }),
    );
    const first = (record.state.get('button-1-0-2/button') as Face).image;
    expect(Buffer.from((await driver.fetchAsset!(first)).data)).toEqual(png('one'));

    fake.set('1/0/2', { text: 'Off', pressed: true, png: png('two') });
    await eventually(() =>
      expect(record.state.get('button-1-0-2/button')).toMatchObject({ text: 'Off', pressed: true }),
    );
    expect((record.state.get('button-1-0-2/button') as Face).image).not.toBe(first);
    // A panel a moment behind can still load the old one.
    await expect(driver.fetchAsset!(first)).resolves.toBeDefined();
    await expect(driver.fetchAsset!('button/9/9/9/x')).rejects.toThrow('changed');
  });

  it('thins out a button that changes fast, ending on its latest look', async () => {
    await start({ buttons: '1/0/0' });
    await eventually(() => expect(record.state.has('button-1-0-0/button')).toBe(true));
    const before = record.updates.length;
    for (let i = 1; i <= 50; i++) fake.set('1/0/0', { text: `${i}` });
    await eventually(() =>
      expect(record.state.get('button-1-0-0/button')).toMatchObject({ text: '50' }),
    );
    const faces = record.updates.slice(before).filter((u) => u.capability === 'button');
    expect(faces.length).toBeLessThan(10);
  });

  it('keeps a held button down while it is held, and lets go when the panel dies', async () => {
    fake.buttons.set('1/0/0', { text: 'Pan' });
    await start({ buttons: '1/0/0' });
    const hold = () => send('button-1-0-0', 'button.hold');
    for (let i = 0; i < 5; i++) {
      await hold();
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    expect(fake.posts).toEqual(['/location/1/0/0/down']);
    await eventually(() =>
      expect(fake.posts).toEqual(['/location/1/0/0/down', '/location/1/0/0/up']),
    );
    // The panel's own release comes too late to matter.
    await send('button-1-0-0', 'button.release');
    expect(fake.posts).toHaveLength(2);
  });

  it('lets go of held buttons when it is stopped', async () => {
    fake.buttons.set('1/0/0', { text: 'Pan' });
    await start();
    await send('companion', 'companion.down', { page: 1, row: 0, column: 0 });
    await driver.destroy();
    expect(fake.posts.at(-1)).toBe('/location/1/0/0/up');
  });

  it('works without live buttons while subscriptions are off, and picks them up later', async () => {
    fake.satellite.subscriptionsEnabled = false;
    fake.buttons.set('1/0/0', { text: 'Go' });
    await start({ buttons: '1/0/0' });
    expect(record.statuses.at(-1)).toContain('unknown_warning: Live buttons: Turn on');
    expect(online('button-1-0-0')).toBe(false);
    await send('companion', 'companion.press', { page: 1, row: 0, column: 0 });

    // Companion drops every client when the setting changes.
    fake.satellite.subscriptionsEnabled = true;
    fake.satellite.disconnectAll();
    await eventually(() => expect(online('button-1-0-0')).toBe(true));
    expect(record.statuses.at(-1)).toBe('ok');
    expect(record.lost).toEqual([]);
  });

  it('reconnects live buttons on their own', async () => {
    await start({ buttons: '1/0/0' });
    await eventually(() => expect(online('button-1-0-0')).toBe(true));
    fake.satellite.disconnectAll();
    await eventually(() => expect(online('button-1-0-0')).toBe(false));
    await eventually(() => expect(online('button-1-0-0')).toBe(true));
    expect(record.lost).toEqual([]);
  });

  it('says when Companion is too old for live buttons', async () => {
    fake.satellite.apiVersion = '1.8.0';
    await start({ buttons: '1/0/0' });
    expect(record.statuses.at(-1)).toContain('need Companion 4.3');
  });

  it('refuses to start when the HTTP API is off or a setting is wrong', async () => {
    fake.httpEnabled = false;
    await expect(start()).rejects.toThrow('HTTP API is turned off');
    fake.httpEnabled = true;
    await expect(start({ buttons: 'one' })).rejects.toThrow('isn’t a page');
    expect(record.statuses.at(-1)).toContain('bad_config');
  });

  it('reports Companion gone', async () => {
    await start();
    await fake.stop();
    await eventually(() => expect(record.lost).toHaveLength(1));
    expect(record.lost[0]).toContain('Can’t reach Companion');
  });
});
