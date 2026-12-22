/** The Shelly driver against fake devices (see fake-shelly.ts for what they can't prove). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  validateLocalEntityDefinition,
  type DriverContext,
  type DriverInstance,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import { createShellyDriver } from '../src/index.ts';
import { FakeGen1, FakeGen2 } from './fake-shelly.ts';

function recordingContext() {
  const record = {
    entities: [] as LocalEntityDefinition[],
    layouts: 0,
    state: new Map<string, unknown>(),
    lost: [] as string[],
    statuses: [] as [string, string | undefined][],
  };
  const ctx: DriverContext = {
    deviceId: 'rack',
    log: () => {},
    updateStatus: (status, message) => record.statuses.push([status, message]),
    setEntities: (entities) => {
      record.entities = entities;
      record.layouts++;
    },
    updateState: (key, capability, state) => record.state.set(`${key}.${capability}`, state),
    setEntityAvailability: () => {},
    publishTelemetry: () => {},
    emitEvent: () => {},
    connectionLost: (reason) => record.lost.push(reason),
  };
  return { ctx, record };
}

const command = (entity: string, action: string, params = {}, capability = 'switch') =>
  ({ entity, capability, action, params }) as LocalCommand;

async function until(check: () => boolean, ms = 4_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

let driver: DriverInstance | undefined;
let shelly: FakeGen1 | FakeGen2;

async function start(password = '', refreshMs = 60_000) {
  const { ctx, record } = recordingContext();
  const port = await shelly.start();
  driver = createShellyDriver(ctx, { requestTimeoutMs: 300, refreshMs });
  const ready = driver.init(
    { host: '127.0.0.1', port, username: 'admin', pollInterval: 1 },
    password ? { password } : {},
  );
  return { record, ready };
}

afterEach(async () => {
  await driver?.destroy();
  driver = undefined;
  await shelly.stop();
});

describe('Shelly driver, Gen2 and later', () => {
  let fake: FakeGen2;
  beforeEach(() => {
    shelly = fake = new FakeGen2();
  });

  it('makes a switch and a power reading per relay, and a sensor per switch input', async () => {
    const { record, ready } = await start();
    await ready;
    expect(record.entities.map((e) => [e.key, e.name, Object.keys(e.capabilities)])).toEqual([
      ['relay1', 'Amp rack', ['switch']],
      ['relay1-power', 'Amp rack power', ['sensor']],
      ['relay2', 'Relay 2', ['switch']],
      ['relay2-power', 'Relay 2 power', ['sensor']],
      ['input1', 'Booth switch', ['sensor']],
    ]);
    for (const entity of record.entities) {
      expect(validateLocalEntityDefinition(entity).ok).toBe(true);
    }
    expect(Object.fromEntries(record.state)).toEqual({
      'relay1.switch': { on: false },
      'relay1-power.sensor': { value: 0 },
      'relay2.switch': { on: true },
      'relay2-power.sensor': { value: 38.2 },
      'input1.sensor': { value: false },
    });
  });

  it('switches relays and reports what the device pushes back', async () => {
    const { record, ready } = await start();
    await ready;
    await driver!.handleCommand(command('relay1', 'set', { on: true }));
    await until(() => (record.state.get('relay1.switch') as { on: boolean }).on);
    await driver!.handleCommand(command('relay2', 'toggle'));
    await until(() => !(record.state.get('relay2.switch') as { on: boolean }).on);
    expect(fake.calls.slice(-2)).toEqual([
      { method: 'Switch.Set', params: { id: 0, on: true } },
      { method: 'Switch.Toggle', params: { id: 1 } },
    ]);
  });

  it('lays pushed changes over what it knows', async () => {
    const { record, ready } = await start();
    await ready;
    fake.change({ 'switch:1': { id: 1, apower: 40.06 }, 'input:0': { id: 0, state: true } });
    await until(() => (record.state.get('input1.sensor') as { value: boolean }).value);
    expect(record.state.get('relay2-power.sensor')).toEqual({ value: 40.1 });
    expect(record.state.get('relay2.switch')).toEqual({ on: true });
    expect(record.layouts).toBe(1);
  });

  it('warns about a fault while it lasts', async () => {
    const { record, ready } = await start();
    await ready;
    fake.change({ 'switch:0': { id: 0, output: false, errors: ['overpower'] } });
    await until(() => record.statuses.length === 1);
    expect(record.statuses[0]).toEqual([
      'unknown_warning',
      'Amp rack: overloaded (too much power)',
    ]);
    fake.change({ 'switch:0': { id: 0, errors: null } });
    await until(() => record.statuses.length === 2);
    expect(record.statuses[1]![0]).toBe('ok');
  });

  it('passes on the reason when the device refuses', async () => {
    const { ready } = await start();
    await ready;
    fake.refuse = true;
    await expect(
      driver!.handleCommand(command('relay1', 'set', { on: true })),
    ).rejects.toMatchObject({
      code: 'device_error',
      message: expect.stringContaining('Overvoltage') as string,
    });
  });

  it('refuses entities that are not relays', async () => {
    const { ready } = await start();
    await ready;
    for (const entity of ['relay3', 'input1', 'relay1-power']) {
      await expect(driver!.handleCommand(command(entity, 'toggle'))).rejects.toMatchObject({
        code: 'unsupported',
      });
    }
  });

  it('follows a renamed output', async () => {
    const { record, ready } = await start();
    await ready;
    fake.config['switch:1'].name = 'Stage box';
    fake.notify('NotifyEvent', {
      ts: 1,
      events: [{ component: 'switch:1', id: 1, event: 'config_changed', ts: 1 }],
    });
    await until(() => record.entities.some((e) => e.name === 'Stage box'));
  });

  it('says so when the device drives a shutter instead', async () => {
    fake.status = { 'cover:0': { id: 0, state: 'stopped' } };
    const { record, ready } = await start();
    await ready;
    expect(record.entities).toEqual([]);
    expect(record.statuses[0]![1]).toMatch(/profile to Switch/);
  });

  it.each([
    ['firmware 2', false],
    ['older firmware', true],
  ])('signs in with a password once and stays signed in (%s)', async (_, legacy) => {
    fake.password = 'secret';
    fake.legacyAuth = legacy;
    const { record, ready } = await start('secret');
    await ready;
    await driver!.handleCommand(command('relay1', 'set', { on: true }));
    await until(() => (record.state.get('relay1.switch') as { on: boolean }).on);
    expect(fake.challenges).toBe(1);

    fake.expireNonce();
    await driver!.handleCommand(command('relay1', 'set', { on: false }));
    expect(fake.challenges).toBe(2);
  });

  it.each([
    ['wrong', /refused the password/],
    ['', /needs a password/],
  ])('reports a bad or missing password (%j)', async (password, message) => {
    fake.password = 'secret';
    const { record, ready } = await start(password);
    await expect(ready).rejects.toThrow(message);
    expect(record.statuses.map(([status]) => status)).toEqual(['authentication_failure']);
    expect(record.lost).toEqual([]);
  });

  it('asks for a reconnect when the connection drops', async () => {
    const { record, ready } = await start();
    await ready;
    fake.dropConnections();
    await until(() => record.lost.length > 0);
    expect(record.lost).toHaveLength(1);
  });

  it('notices a device that lost power without closing the connection', async () => {
    const { record, ready } = await start('', 50);
    await ready;
    fake.silent = true;
    await until(() => record.lost.length > 0);
    expect(record.lost).toEqual([expect.stringMatching(/stopped answering/)]);
  });
});

describe('Shelly driver, Gen1', () => {
  let fake: FakeGen1;
  beforeEach(() => {
    shelly = fake = new FakeGen1();
  });

  it('reads relays, names and power', async () => {
    const { record, ready } = await start();
    await ready;
    expect(record.entities.map((e) => [e.key, e.name])).toEqual([
      ['relay1', 'Left pars'],
      ['relay1-power', 'Left pars power'],
      ['relay2', 'Relay 2'],
      ['relay2-power', 'Relay 2 power'],
    ]);
    expect(record.state.get('relay2.switch')).toEqual({ on: true });
    expect(record.state.get('relay2-power.sensor')).toEqual({ value: 155 });
  });

  it('switches relays and reads the result back', async () => {
    const { record, ready } = await start();
    await ready;
    await driver!.handleCommand(command('relay1', 'set', { on: true }));
    await until(() => (record.state.get('relay1.switch') as { on: boolean }).on, 500);
    await driver!.handleCommand(command('relay2', 'toggle'));
    expect(fake.commands).toEqual(['/relay/0?turn=on', '/relay/1?turn=toggle']);
  });

  it('sees changes made elsewhere', async () => {
    const { record, ready } = await start();
    await ready;
    fake.status.relays[0].ison = true;
    await until(() => (record.state.get('relay1.switch') as { on: boolean }).on);
  });

  it('fails when an overloaded relay stays off, and warns', async () => {
    fake.status.relays[0].overpower = true;
    const { record, ready } = await start();
    await ready;
    expect(record.statuses[0]![0]).toBe('unknown_warning');
    await expect(driver!.handleCommand(command('relay1', 'set', { on: true }))).rejects.toThrow(
      /overloaded/,
    );
  });

  it('shows no power for a Shelly 1, whose meter is a typed-in constant', async () => {
    fake.type = 'SHSW-1';
    fake.status.relays.length = 1;
    fake.status.meters.length = 1;
    fake.settings.relays = [{ name: null }];
    const { record, ready } = await start();
    await ready;
    expect(record.entities.map((e) => [e.key, e.name])).toEqual([['relay1', 'Stage Shelly']]);
  });

  it('offers no relays in roller mode', async () => {
    fake.settings.mode = 'roller';
    const { record, ready } = await start();
    await ready;
    expect(record.entities).toEqual([]);
    await expect(driver!.handleCommand(command('relay1', 'toggle'))).rejects.toMatchObject({
      code: 'unsupported',
    });
  });

  it('signs in, and reports a refused password', async () => {
    fake.password = 'secret';
    const { record, ready } = await start('secret');
    await ready;
    expect(record.entities).toHaveLength(4);
    await driver!.destroy();
    await expect(
      driver!.init({ host: '127.0.0.1', port: fake.port }, { password: 'wrong' }),
    ).rejects.toThrow(/refused the password/);
    expect(record.statuses.at(-1)![0]).toBe('authentication_failure');
  });

  it('asks for a reconnect after two missed polls', async () => {
    const { record, ready } = await start();
    await ready;
    fake.silent = true;
    await until(() => record.lost.length > 0);
    expect(record.lost).toHaveLength(1);
  });

  it('does not take some other web server for a Shelly', async () => {
    fake.type = undefined as unknown as string;
    const { ready } = await start();
    await expect(ready).rejects.toThrow(/isn’t a Shelly/);
  });
});
