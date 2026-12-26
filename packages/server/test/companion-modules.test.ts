/** Companion modules through the whole server: installed from a file, added, used and killed. */
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DriverManifest } from '@enlighten/core';
import type { DeviceProcess } from '../src/drivers/device-process.ts';
import { installModule } from '../src/drivers/install-module.ts';
import { DriverRegistry, moduleDrivers } from '../src/drivers/registry.ts';
import { Http, setUpAdmin, startServer } from './helpers.ts';

const FIXTURES = fileURLToPath(
  new URL('../../../drivers/companion-module/test/fixtures/', import.meta.url),
);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'enlighten-modules-'));
});
// Windows holds on to a killed module's folder for a moment.
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));

/** Pack a module as its developers would: everything in one folder. */
async function pack(edit?: (folder: string) => void): Promise<string> {
  const source = path.join(dir, 'source');
  cpSync(FIXTURES + 'lamps-v1', path.join(source, 'pkg'), { recursive: true });
  edit?.(path.join(source, 'pkg'));
  const file = path.join(dir, 'module.tgz');
  await tar.create({ gzip: true, file, cwd: source }, ['pkg']);
  return file;
}

describe('installing a module', () => {
  it('unpacks it into a folder of its own', async () => {
    const modules = path.join(dir, 'modules');
    const installed = await installModule(await pack(), modules);
    expect(installed).toMatchObject({ id: 'lamps-v1', version: '1.0.0' });
    expect(readdirSync(modules)).toEqual(['lamps-v1']);
    expect(moduleDrivers(modules).drivers.map((d) => d.manifest.id)).toEqual([
      'companion-module-lamps-v1',
    ]);
  });

  it('reads how its device is found on the network, leaving out what makes no sense', async () => {
    const modules = path.join(dir, 'modules');
    const withQueries = await pack((folder) => {
      const file = path.join(folder, 'companion', 'manifest.json');
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as object;
      const bonjourQueries = {
        lampHost: [
          { type: 'Lamps', protocol: 'tcp', txt: { class: 'Lamp' } },
          { type: 'lamp_ctrl', protocol: 'carrier-pigeon' },
        ],
        other: { type: 'lights', protocol: 'udp', port: 9 },
        wrong: 7,
      };
      writeFileSync(file, JSON.stringify({ ...manifest, bonjourQueries }));
    });
    await installModule(withQueries, modules);
    expect(moduleDrivers(modules).drivers[0]!.manifest.discovery).toEqual([
      {
        mdns: { type: 'lamps', protocol: 'tcp', txt: { class: 'Lamp' } },
        config: { lampHost: '{address}:{port}' },
      },
      { mdns: { type: 'lights', protocol: 'udp', port: 9 }, config: { other: '{address}:{port}' } },
    ]);
  });

  it('refuses a second version, and files that are not modules, leaving nothing behind', async () => {
    const modules = path.join(dir, 'modules');
    const good = await pack();
    await installModule(good, modules);
    await expect(installModule(good, modules)).rejects.toThrow('already installed');

    const manifest = (text: string) => (folder: string) =>
      writeFileSync(path.join(folder, 'companion', 'manifest.json'), text);
    const runtime = { api: 'nodejs-ipc', apiVersion: '1.15.1', entrypoint: '../main.js' };
    const other = JSON.stringify({ id: 'lamps-v1', name: 'l', version: '2.0.0', runtime });
    await expect(installModule(await pack(manifest(other)), modules)).rejects.toThrow(
      'Version 1.0.0 of lamps-v1 is installed',
    );
    const escaping = JSON.stringify({ id: '../x', name: 'l', version: '1.0.0', runtime });
    await expect(installModule(await pack(manifest(escaping)), modules)).rejects.toThrow(
      'usable id',
    );
    const newer = {
      id: 'n',
      name: 'n',
      version: '1.0.0',
      runtime: { ...runtime, apiVersion: '3.0.0' },
    };
    await expect(
      installModule(await pack(manifest(JSON.stringify(newer))), modules),
    ).rejects.toThrow('not supported');
    expect(readdirSync(modules)).toEqual(['lamps-v1']);
  });
});

/** A complete little 1.x module without the libraries, which it couldn't reach once installed. */
const STANDALONE = `
const send = (name, payload, callbackId) =>
  process.send({ direction: 'call', name, payload: JSON.stringify(payload), callbackId });
const answers = {
  getConfigFields: () => ({ fields: [{ type: 'textinput', id: 'host', label: 'IP', default: '192.0.2.1' }] }),
  init: ({ config }) => {
    send('setActionDefinitions', { actions: [{ id: 'say', name: 'Say', options: [{ type: 'textinput', id: 'text', default: 'hi' }] }] });
    send('setVariableDefinitions', { variables: [{ id: 'host', name: 'Host' }, { id: 'pid', name: 'Pid' }, { id: 'said', name: 'Said' }, { id: 'token', name: 'Token' }], newValues: [{ id: 'token', value: config.token }, { id: 'host', value: config.host }, { id: 'pid', value: process.pid }] });
    send('set-status', { status: 'ok', message: null });
    return { newUpgradeIndex: -1 };
  },
  executeAction: ({ action }) => {
    send('setVariableValues', { newValues: [{ id: 'said', value: action.options.text }] });
    if (action.options.text === 'pair') {
      const config = { host: '10.4.5.6', token: 'the-token' };
      send('saveConfig', { config });
      send('saveConfig', { config: { ...config, port: 'wrong' } });
    }
    return { success: true };
  },
  updateFeedbacks: () => {},
  destroy: () => {},
};
process.on('message', (m) => {
  if (m.direction !== 'call') return;
  const result = answers[m.name](JSON.parse(m.payload));
  process.send({ direction: 'response', callbackId: m.callbackId, success: true, payload: JSON.stringify(result ?? {}) });
});
setInterval(() => {}, 1000);
send('register', { apiVersion: '1.12.0', connectionId: process.env.CONNECTION_ID, verificationToken: process.env.VERIFICATION_TOKEN }, 1);
`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('a module as a device', () => {
  it('is added, used, and never outlives its driver', async () => {
    const modules = path.join(dir, 'modules');
    await installModule(
      await pack((folder) => writeFileSync(path.join(folder, 'main.js'), STANDALONE)),
      modules,
    );
    const { server, base } = await startServer({
      drivers: new DriverRegistry([]),
      modulesDir: modules,
    });
    try {
      const http = new Http(base);
      await setUpAdmin(http);
      const [driver] = (await http.get('/api/drivers')).body as DriverManifest[];
      expect(driver!.name).toBe('Test Lamps 1 (Companion module)');

      const added = await http.post('/api/devices', {
        driverId: driver!.id,
        label: 'Lamps',
        config: { host: '10.1.2.3' },
      });
      expect(added.status).toBe(201);
      const { id } = added.body as { id: string };
      const sensor = (name: string) =>
        server.state.snapshot('*').find((s) => s.definition.key === `var.${name}`)?.state.sensor
          ?.value;
      await expect.poll(() => sensor('host'), { timeout: 8_000 }).toBe('10.1.2.3');

      const entity = server.state.snapshot('*').find((s) => s.definition.key === 'module')!;
      const result = await server.router.execute(
        {
          entityId: entity.definition.id,
          capability: 'module',
          action: 'run',
          params: { action: 'say', options: { text: 'hello' } },
        },
        { kind: 'system' },
      );
      expect(result).toEqual({ ok: true });
      await expect.poll(() => sensor('said')).toBe('hello');

      // The module changes its address and adds a token, which its form doesn't have.
      await server.router.execute(
        {
          entityId: entity.definition.id,
          capability: 'module',
          action: 'run',
          params: { action: 'say', options: { text: 'pair' } },
        },
        { kind: 'system' },
      );
      const saved = async () => (await http.get(`/api/devices/${id}`)).body;
      await expect.poll(saved).toMatchObject({
        config: { host: '10.4.5.6', 'enlighten-variables': '*' },
        secretsSet: ['enlighten-kept'],
      });
      expect(JSON.stringify(await saved())).not.toContain('the-token');
      const exported = async (query: string) =>
        JSON.stringify((await http.get(`/api/config/export${query}`)).body);
      expect(await exported('')).not.toContain('the-token');
      expect(await exported('?includeSecrets=true')).toContain('the-token');
      expect(sensor('token')).toBe(null);

      // The driver's process dies without a chance to stop the module.
      const orphan = sensor('pid') as number;
      expect(alive(orphan)).toBe(true);
      process.kill((server.devices.targetFor(id) as DeviceProcess).pid!, 'SIGKILL');
      await expect.poll(() => alive(orphan), { timeout: 5_000 }).toBe(false);
      // And both come back.
      await expect.poll(() => sensor('pid'), { timeout: 10_000 }).not.toBe(orphan);
      const next = sensor('pid') as number;
      expect([sensor('host'), sensor('token')]).toEqual(['10.4.5.6', 'the-token']);

      // An admin's change leaves what the module saved.
      const edited = await http.put(`/api/devices/${id}`, {
        config: { 'enlighten-variables': 'host, token' },
      });
      expect(edited.body).toMatchObject({ config: { host: '10.4.5.6' } });
      await expect.poll(() => alive(next), { timeout: 5_000 }).toBe(false);
      await expect.poll(() => sensor('token'), { timeout: 5_000 }).toBe('the-token');
      const last = server.devices.targetFor(id) as DeviceProcess;
      const driverPid = last.pid!;
      await http.delete(`/api/devices/${id}`);
      await expect.poll(() => alive(driverPid), { timeout: 5_000 }).toBe(false);
    } finally {
      await server.close();
    }
  }, 40_000);
});

describe('the modules page', () => {
  it('installs a package, whose driver works at once, and removes it when unused', async () => {
    const modules = path.join(dir, 'modules');
    const { server, base } = await startServer({
      drivers: new DriverRegistry([]),
      modulesDir: modules,
    });
    try {
      const http = new Http(base);
      const upload = (body: Uint8Array<ArrayBuffer>, cookie = http.cookieHeader) =>
        fetch(`${base}/api/modules`, {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream', cookie },
          body,
        });
      const file = await pack((folder) => writeFileSync(path.join(folder, 'main.js'), STANDALONE));
      const good = new Uint8Array(readFileSync(file));
      expect((await upload(good, '')).status).toBe(401);
      await setUpAdmin(http);
      expect((await http.get('/api/modules')).body).toEqual({ modules: [], problems: [] });

      const bad = await upload(new TextEncoder().encode('not a package'));
      expect(bad.status).toBe(400);
      expect(await bad.json()).toEqual({ error: 'It is not a .tgz package, or it is damaged' });
      expect((await http.post('/api/modules', {})).status).toBe(415);

      const driverId = 'companion-module-lamps-v1';
      const info = { id: 'lamps-v1', version: '1.0.0', driverId, devices: [], needsRestart: false };
      const installed = await upload(good);
      expect(installed.status).toBe(201);
      expect(await installed.json()).toMatchObject(info);
      const again = await upload(good);
      expect(again.status).toBe(400);
      expect(await again.json()).toMatchObject({
        error: expect.stringContaining('already installed') as string,
      });
      // Nothing of the uploads is left.
      expect(readdirSync(modules)).toEqual(['lamps-v1']);

      const added = await http.post('/api/devices', {
        driverId,
        label: 'Lamps',
        config: { host: '10.1.2.3' },
      });
      expect(added.status).toBe(201);
      const { id } = added.body as { id: string };
      const status = async () =>
        ((await http.get(`/api/devices/${id}`)).body as { status: string }).status;
      await expect.poll(status, { timeout: 8_000 }).toBe('ok');

      const refused = await http.delete('/api/modules/lamps-v1');
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ error: expect.stringContaining('Lamps') as string });
      expect((await http.get('/api/modules')).body).toMatchObject({
        modules: [{ devices: ['Lamps'] }],
      });

      await http.delete(`/api/devices/${id}`);
      // Windows can hold on to the files of the process that just ended.
      await expect
        .poll(async () => (await http.delete('/api/modules/lamps-v1')).status, { timeout: 5_000 })
        .toBe(204);
      expect(readdirSync(modules)).toEqual([]);
      expect((await http.get('/api/drivers')).body).toEqual([]);
      expect((await http.delete('/api/modules/lamps-v1')).status).toBe(404);
    } finally {
      await server.close();
    }
  }, 40_000);

  it('starts devices that were waiting for their module', async () => {
    const modules = path.join(dir, 'modules');
    const dbPath = path.join(dir, 'enlighten.db');
    const file = await pack((folder) => writeFileSync(path.join(folder, 'main.js'), STANDALONE));
    await installModule(file, modules);
    const options = { drivers: new DriverRegistry([]), modulesDir: modules, dbPath };
    const first = await startServer(options);
    const http = new Http(first.base);
    await setUpAdmin(http);
    await http.post('/api/devices', { driverId: 'companion-module-lamps-v1', label: 'Lamps' });
    await first.server.close();
    await expect
      .poll(() => {
        rmSync(modules, { recursive: true, force: true });
        return existsSync(modules);
      })
      .toBe(false);

    const second = await startServer(options);
    try {
      const status = () => second.server.devices.list()[0]!.status;
      expect(status()).toBe('bad_config');
      const response = await fetch(`${second.base}/api/modules`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', cookie: http.cookieHeader },
        body: new Uint8Array(readFileSync(file)),
      });
      expect(response.status).toBe(201);
      await expect.poll(status, { timeout: 8_000 }).toBe('ok');
    } finally {
      await second.server.close();
    }
  }, 40_000);
});
