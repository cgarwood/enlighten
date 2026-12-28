/** First-run setup: the steps after the first admin account. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthStatus, RoomInfo } from '@enlighten/core';
import { Http, is, setUpAdmin, startServer, TestClient, type RunningServer } from './helpers.ts';

let running: RunningServer;
let admin: Http;
let dir: string;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'enlighten-setup-'));
  running = await startServer({ siteName: 'My Site', dashboardsDir: dir });
  admin = new Http(running.base);
  await setUpAdmin(admin);
});
afterEach(async () => {
  await running.server.close();
  rmSync(dir, { recursive: true, force: true });
});

const step = async (who = admin) =>
  ((await who.get('/api/auth/status')).body as AuthStatus).setupStep;
const rooms = async () => (await admin.get('/api/rooms')).body as RoomInfo[];
/** Enlighten's own entities are there from the start. */
const entityIds = () => running.server.state.snapshot('*').map((s) => s.definition.id);

describe('first-run setup', () => {
  it('names the site and its first room, in entity ids too, and tells open browsers', async () => {
    expect(await step()).toBe('site');
    await admin.post('/api/variables', { id: 'walk_in', name: 'Walk-in', type: 'boolean' });
    const before = entityIds();
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((id) => id.startsWith('my-site/main-room/'))).toBe(true);
    const client = await TestClient.connect(running.wsUrl, { http: admin });
    await client.waitFor(is('welcome'));

    const named = await admin.post('/api/setup/site', {
      siteName: 'Hope Chapel',
      roomName: 'Sanctuary',
    });
    expect(named.body).toEqual({ room: { id: 'sanctuary', name: 'Sanctuary' } });
    expect(await step()).toBe('devices');
    await client.waitFor(is('names-changed', (m) => m.site.id === 'hope-chapel'));
    client.close();

    const ids = entityIds();
    expect(ids).toHaveLength(before.length);
    expect(ids.every((id) => id.startsWith('hope-chapel/sanctuary/enlighten/'))).toBe(true);
    // Requests that name an entity by its new id are taken.
    const device = (await admin.post('/api/devices', { driverId: 'simulator', enabled: false }))
      .body as { id: string };
    const label = (site: string) =>
      admin.put(`/api/entities/${encodeURIComponent(`${site}/${device.id}/ch-1`)}`, { name: 'X' });
    expect((await label('hope-chapel/sanctuary')).status).toBe(200);
    expect((await label('my-site/main-room')).status).toBe(404);
  });

  it('can go back: renames without a second room, and keeps the ids once there are devices', async () => {
    await admin.post('/api/setup/site', { siteName: 'Hope', roomName: 'Hall' });
    await admin.post('/api/setup/site', { siteName: 'Hope', roomName: 'Sanctuary' });
    expect((await rooms()).map((r) => r.id)).toEqual(['sanctuary']);

    await admin.post('/api/devices', {
      driverId: 'simulator',
      label: 'Desk',
      enabled: false,
      room: 'sanctuary',
    });
    await admin.post('/api/setup/site', { siteName: 'Hope Chapel', roomName: 'Main hall' });
    expect((await rooms()).map(({ id, name }) => ({ id, name }))).toEqual([
      { id: 'sanctuary', name: 'Main hall' },
    ]);
    expect(running.server.config.getSettings()).toEqual({
      site: { id: 'hope', name: 'Hope Chapel' },
      room: { id: 'sanctuary', name: 'Main hall' },
    });
  });

  it('remembers its step until it is finished, and then can’t be repeated', async () => {
    expect((await admin.put('/api/setup/step', { step: 'dashboard' })).status).toBe(204);
    expect(await step()).toBe('dashboard');
    expect((await admin.put('/api/setup/step', { step: 'nonsense' })).status).toBe(400);
    await admin.put('/api/setup/step', { step: null });
    expect(await step()).toBeUndefined();
    const late = await admin.post('/api/setup/site', { siteName: 'A', roomName: 'B' });
    expect(late.status).toBe(409);
  });

  it('is for admins only', async () => {
    await admin.post('/api/users', {
      username: 'tech',
      role: 'technician',
      password: 'tech-pass-1',
    });
    const tech = new Http(running.base);
    await tech.post('/api/auth/login', { username: 'tech', password: 'tech-pass-1' });
    expect(await step(tech)).toBeUndefined();
    expect((await tech.put('/api/setup/step', { step: null })).status).toBe(403);
    expect(
      (await new Http(running.base).post('/api/setup/site', { siteName: 'A', roomName: 'B' }))
        .status,
    ).toBe(401);
  });
});

it('skips the steps on a server that already has rooms', async () => {
  const other = await startServer();
  try {
    other.server.config.rooms.create('Hall');
    const http = new Http(other.base);
    await setUpAdmin(http);
    expect(((await http.get('/api/auth/status')).body as AuthStatus).setupStep).toBeUndefined();
  } finally {
    await other.server.close();
  }
});
