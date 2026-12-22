/**
 * Drivers whose settings form comes from their own code and that connect by themselves, as a
 * hosted Companion module will. Real server, real child processes, fake device.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConfigField } from '@enlighten/core';
import { DriverRegistry } from '../src/drivers/registry.ts';
import { manifest } from './fixtures/self-connecting-driver.ts';
import { Http, setUpAdmin, startServer, type RunningServer } from './helpers.ts';

const entry = (name: string) => new URL(`./fixtures/${name}.ts`, import.meta.url).href;

let running: RunningServer;
let http: Http;

beforeEach(async () => {
  running = await startServer({
    drivers: new DriverRegistry([
      { manifest, entry: entry('self-connecting-driver') },
      // Says it makes its own form, but the driver behind it doesn't.
      { manifest: { ...manifest, id: 'formless' }, entry: entry('misbehaving-driver') },
      { manifest: { ...manifest, id: 'missing' }, entry: entry('no-such-driver') },
    ]),
  });
  http = new Http(running.base);
  await setUpAdmin(http);
});

afterEach(() => running.server.close());

const add = (config: unknown, extra: Record<string, unknown> = {}) =>
  http.post('/api/devices', { driverId: 'self-connecting', label: 'Hub', config, ...extra });
const device = async (id: string) =>
  (await http.get(`/api/devices/${id}`)).body as { status: string; config: unknown };

describe('a settings form made by the driver', () => {
  it('is available before there is a device, without starting the driver', async () => {
    const result = await http.get('/api/drivers/self-connecting/config-fields');
    expect(result.status).toBe(200);
    const fields = result.body as ConfigField[];
    expect(fields.map((f) => f.id)).toEqual(['info', 'host', 'delay', 'password']);
    expect(fields[0]!.label).toBe('About');
  });

  it('is what the settings are checked against', async () => {
    const refused = await add({ delay: -1 });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({
      fields: { host: 'is required', delay: 'must be between 0 and 60000' },
    });
    expect((await http.get('/api/devices')).body).toEqual([]);

    const added = await add({ host: '127.0.0.1' }, { secrets: { password: 'x' } });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      config: { host: '127.0.0.1', delay: 20 },
      secretsSet: ['password'],
    });
  });

  it('comes from the running device when there is one, and from a new process when not', async () => {
    const { id } = (await add({ host: '127.0.0.1' })).body as { id: string };
    const label = async () =>
      ((await http.get(`/api/devices/${id}/config-fields`)).body as ConfigField[])[0]!.label;
    await expect.poll(async () => (await device(id)).status, { timeout: 8_000 }).toBe('ok');
    expect(await label()).toBe('Running');

    await http.put(`/api/devices/${id}`, { enabled: false });
    expect(await label()).toBe('About');
    const edited = await http.put(`/api/devices/${id}`, { config: { host: '127.0.0.2' } });
    expect(edited.body).toMatchObject({ config: { host: '127.0.0.2' }, enabled: false });
  });

  it('says so when the driver has no form or cannot load', async () => {
    for (const id of ['formless', 'missing']) {
      const result = await http.get(`/api/drivers/${id}/config-fields`);
      expect(result.status).toBe(502);
      expect(result.body).toMatchObject({
        error: expect.stringContaining('could not say what its settings are') as string,
      });
    }
    expect((await http.get('/api/drivers/nope/config-fields')).status).toBe(404);
  });
});
