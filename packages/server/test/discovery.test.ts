/** Devices found on the network, through the real server with a stand-in for the network. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DiscoveryStatus } from '@enlighten/core';
import type { DiscoverySource, SourceEvents } from '../src/discovery/process.ts';
import type { DiscoveryRequest, Sighting } from '../src/discovery/sighting.ts';
import { Http, is, setUpAdmin, startServer, TestClient, type RunningServer } from './helpers.ts';

const seen = (part: Partial<Sighting>): Sighting => ({
  key: 'hub',
  source: 'mdns',
  service: 'blackmagic.tcp',
  name: 'Rack hub',
  host: 'hub.local',
  port: 9990,
  addresses: ['192.0.2.9'],
  txt: { class: 'Videohub', 'unique id': 'AB12' },
  ...part,
});

let running: RunningServer;
let admin: Http;
let events: SourceEvents;
let requests: DiscoveryRequest[];
let stops: number;

const network = (given: SourceEvents): DiscoverySource => {
  events = given;
  setTimeout(() => given.started(), 0);
  return { send: (r) => void requests.push(r), stop: () => void stops++ };
};

beforeEach(async () => {
  requests = [];
  stops = 0;
  running = await startServer({ discovery: network });
  admin = new Http(running.base);
  await setUpAdmin(admin);
});
afterEach(() => running.server.close());

const status = async () => (await admin.get('/api/discovery')).body as DiscoveryStatus;
const hear = (part: Partial<Sighting> = {}) => events.report({ t: 'seen', sighting: seen(part) });
/** Add the hub, without starting it: nothing answers at these addresses. */
const addHub = async (host: string) =>
  (
    (
      await admin.post('/api/devices', {
        driverId: 'blackmagic-videohub',
        label: 'Main hub',
        enabled: false,
        config: { host },
      })
    ).body as { id: string }
  ).id;
/** Make as if it runs, with this status. */
const pretend = (id: string, state: 'ok' | 'connection_failure') => {
  running.server.config.updateDevice(id, { enabled: true });
  running.server.state.setDeviceStatus(id, state);
};

describe('discovery', () => {
  it('asks for what the drivers look for, and tells pages what was found', async () => {
    const client = await TestClient.connect(running.wsUrl, { http: admin });
    await client.waitFor(is('welcome'));
    expect(requests[0]).toMatchObject({
      t: 'look-for',
      lookFor: { ssdp: ['roku:ecp'], mdns: expect.arrayContaining(['blackmagic.tcp']) as string[] },
    });
    hear();
    hear({ key: 'x', service: 'blackmagic.tcp', txt: { class: 'HyperDeck' } });
    await client.waitFor(is('discovery-changed'));
    expect(await status()).toEqual({
      available: true,
      enabled: true,
      found: [
        {
          key: 'blackmagic-videohub:ab12',
          name: 'Rack hub',
          address: '192.0.2.9',
          options: [
            {
              driverId: 'blackmagic-videohub',
              driverName: 'Blackmagic Videohub',
              config: { host: '192.0.2.9' },
            },
          ],
        },
      ],
      moved: [],
      ignored: [],
    });
    events.report({ t: 'gone', key: 'hub' });
    expect((await status()).found).toEqual([]);
    client.close();
  });

  it('does not offer a device that is set up, by address or host name', async () => {
    hear();
    const id = await addHub('HUB.local');
    expect((await status()).found).toEqual([]);
    await admin.put(`/api/devices/${id}`, { config: { host: '192.0.2.9' } });
    expect((await status()).found).toEqual([]);
    await admin.put(`/api/devices/${id}`, { config: { host: '192.0.2.10' } });
    expect((await status()).found).toHaveLength(1);
  });

  it('offers a new address for a device it knows, only while that cannot be reached', async () => {
    const id = await addHub('192.0.2.9');
    hear();
    pretend(id, 'ok');
    await status();
    hear({ addresses: ['192.0.2.77'] });
    expect(await status()).toMatchObject({ found: [], moved: [] });

    pretend(id, 'connection_failure');
    expect(await status()).toMatchObject({
      found: [],
      moved: [
        { deviceId: id, label: 'Main hub', address: '192.0.2.77', config: { host: '192.0.2.77' } },
      ],
    });
    const update = (address: string) =>
      admin.post('/api/discovery/update', { deviceId: id, address });
    expect((await update('192.0.2.50')).status).toBe(409);
    expect(running.server.config.getDevice(id)!.config.host).toBe('192.0.2.9');
    expect((await update('192.0.2.77')).status).toBe(200);
    expect(running.server.config.getDevice(id)!.config).toEqual({ host: '192.0.2.77', port: 9990 });
    expect(await status()).toMatchObject({ found: [], moved: [] });
  });

  it('does not take another device for one that is away', async () => {
    const id = await addHub('192.0.2.9');
    hear();
    // Never worked, so what is at its address may be something else.
    pretend(id, 'connection_failure');
    await status();
    hear({ addresses: ['192.0.2.77'] });
    expect(await status()).toMatchObject({ moved: [], found: [{ address: '192.0.2.77' }] });

    // Recognised now; then another hub gets its address.
    hear();
    pretend(id, 'ok');
    await status();
    pretend(id, 'connection_failure');
    events.report({ t: 'gone', key: 'hub' });
    hear({ key: 'other', name: 'Other', txt: { class: 'Videohub', 'unique id': 'CD34' } });
    expect(await status()).toMatchObject({ moved: [], found: [{ name: 'Other' }] });
    // If it works with that one, it has been replaced.
    pretend(id, 'ok');
    expect(await status()).toMatchObject({ moved: [], found: [] });
  });

  it('can ignore what was found, also when its address changes', async () => {
    hear();
    const { key } = (await status()).found[0]!;
    await admin.post('/api/discovery/ignore', { key });
    hear({ addresses: ['192.0.2.77'] });
    expect(await status()).toMatchObject({ found: [], ignored: [{ key, name: 'Rack hub' }] });
    await admin.post('/api/discovery/unignore', { key });
    expect(await status()).toMatchObject({ found: [{ key }], ignored: [] });
    expect((await admin.post('/api/discovery/ignore', { key: 'nothing' })).status).toBe(404);
  });

  it('can be turned off, and says what is wrong', async () => {
    await admin.post('/api/discovery/search');
    expect(requests.at(-1)).toEqual({ t: 'search' });
    events.report({ t: 'problem', source: 'mdns', message: 'port in use' });
    expect((await status()).problem).toBe('port in use');
    events.report({ t: 'problem', source: 'mdns' });
    expect(await status()).not.toHaveProperty('problem');

    hear();
    expect((await admin.put('/api/discovery', { enabled: false })).body).toMatchObject({
      enabled: false,
      found: [],
    });
    expect(stops).toBe(1);
    expect((await admin.post('/api/discovery/search')).status).toBe(409);
    expect((await admin.put('/api/discovery', { enabled: true })).body).toMatchObject({
      enabled: true,
    });
  });

  it('is for admins, and off unless asked for', async () => {
    expect((await new Http(running.base).get('/api/discovery')).status).toBe(401);
    const plain = await startServer();
    const http = new Http(plain.base);
    await setUpAdmin(http);
    expect((await http.get('/api/discovery')).body).toMatchObject({
      available: false,
      enabled: false,
    });
    await http.put('/api/discovery', { enabled: true });
    expect((await http.get('/api/discovery')).body).toMatchObject({ enabled: false });
    await plain.server.close();
  });
});
