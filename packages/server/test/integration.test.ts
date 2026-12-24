/**
 * End-to-end: the real server with the simulator driver in its own process, driven through
 * the WebSocket API and the REST API exactly as the web app uses them.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EntityId, EntitySnapshot } from '@enlighten/core';
import type { EnlightenServer } from '../src/app.ts';
import type { ConfigExport } from '../src/db/config-store.ts';
import { Http, is, setUpAdmin, startServer, TestClient } from './helpers.ts';

describe('server with the simulator driver', () => {
  let server: EnlightenServer;
  let wsUrl: string;
  let http: Http;
  let deviceId: string;
  let client: TestClient;
  const entity = (key: string): EntityId => `example-church/main-room/${deviceId}/${key}`;

  const api = (path: string, init?: { method?: string; body?: string }) =>
    http.request(
      init?.method ?? 'GET',
      path,
      init?.body === undefined ? undefined : (JSON.parse(init.body) as unknown),
    );

  beforeAll(async () => {
    const running = await startServer({ commandTimeoutMs: 2_000 });
    server = running.server;
    wsUrl = running.wsUrl;
    http = new Http(running.base);
    await setUpAdmin(http);

    const created = await api('/api/devices', {
      method: 'POST',
      body: JSON.stringify({
        driverId: 'simulator',
        label: 'Sim mixer',
        config: { channels: 2, sources: 3, latencyMs: 100 },
      }),
    });
    expect(created.status).toBe(201);
    deviceId = (created.body as { id: string }).id;

    client = await TestClient.connect(wsUrl, { http });
  });

  afterAll(async () => {
    client?.close();
    await server?.close();
  });

  it('greets with the protocol version, server time and room', async () => {
    const welcome = await client.waitFor(is('welcome'));
    expect(welcome).toMatchObject({
      protocol: 1,
      site: { id: 'example-church', name: 'Example Church' },
      room: { id: 'main-room', name: 'Main Room' },
    });
    expect(Math.abs(welcome.serverTime - Date.now())).toBeLessThan(5_000);
  });

  it('delivers live entities from the driver process once it connects', async () => {
    client.send({ type: 'subscribe', entities: '*' });
    await client.waitFor(is('snapshot'));
    // The driver may connect before or after the subscription; wait until ch1 is online.
    let ch1: EntitySnapshot | undefined;
    for (let i = 0; i < 100 && !ch1?.availability.online; i++) {
      ch1 = server.state.get(entity('ch1'));
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(ch1?.definition).toMatchObject({ name: 'Channel 1', deviceId });
    expect(ch1?.state).toMatchObject({ level: { value: 0.75, db: 0 }, mute: { muted: false } });
  });

  it('routes a command to the device and confirms it with a state update', async () => {
    client.clear();
    client.send({
      type: 'command',
      id: 'mute-1',
      command: {
        entityId: entity('ch1'),
        capability: 'mute',
        action: 'set',
        params: { muted: true },
      },
    });

    const result = await client.waitFor(is('command-result', (m) => m.id === 'mute-1'));
    expect(result).toEqual({ type: 'command-result', id: 'mute-1', ok: true });

    // The simulator confirms after its 100 ms latency.
    const confirmed = await client.waitFor(
      is('state', (m) => m.entityId === entity('ch1') && m.capability === 'mute'),
    );
    expect(confirmed.state).toEqual({ muted: true });
    expect(server.state.get(entity('ch1'))?.state.mute).toEqual({ muted: true });
  });

  it('selects a source on the switcher', async () => {
    client.clear();
    client.send({
      type: 'command',
      id: 'src',
      command: {
        entityId: entity('switcher'),
        capability: 'source-select',
        action: 'select',
        params: { option: 'src3' },
      },
    });
    await client.waitFor(is('command-result', (m) => m.id === 'src' && m.ok));
    const state = await client.waitFor(is('state', (m) => m.entityId === entity('switcher')));
    expect(state.state).toMatchObject({ selected: 'src3' });
  });

  it('rejects bad commands with a coded error and no state change', async () => {
    client.clear();
    client.send({
      type: 'command',
      id: 'bad',
      command: {
        entityId: entity('ch1'),
        capability: 'level',
        action: 'set',
        params: { value: 7 },
      },
    });
    const result = await client.waitFor(is('command-result', (m) => m.id === 'bad'));
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_params' } });

    client.send({ type: 'subscribe', entities: 42 });
    await client.waitFor(is('error', (m) => m.code === 'bad_message'));
  });

  it('streams meter telemetry only to clients that ask for it', async () => {
    const quiet = await TestClient.connect(wsUrl, { http });
    quiet.send({ type: 'subscribe', entities: '*' });

    client.send({ type: 'telemetry-subscribe', entities: [entity('ch2')], maxRateHz: 10 });
    const frame = await client.waitFor(is('telemetry'));
    expect(
      frame.frames.every((f) => f.entityId === entity('ch2') && f.capability === 'meter'),
    ).toBe(true);
    expect(frame.frames[0]?.values).toHaveLength(2);

    await new Promise((r) => setTimeout(r, 300));
    expect(quiet.messages.some((m) => m.type === 'telemetry')).toBe(false);
    quiet.close();
    client.send({ type: 'telemetry-unsubscribe', entities: '*' });
  });

  it('answers pings with the server time', async () => {
    client.send({ type: 'ping', id: 'p1' });
    const pong = await client.waitFor(is('pong', (m) => m.id === 'p1'));
    expect(typeof pong.serverTime).toBe('number');
  });

  it('greys out entities when the device is disabled and restores them when enabled', async () => {
    client.clear();
    const disabled = await api(`/api/devices/${deviceId}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled: false }),
    });
    expect(disabled.body).toMatchObject({ enabled: false, status: 'disabled' });
    await client.waitFor(
      is('device-status', (m) => m.deviceId === deviceId && m.status === 'disabled'),
    );
    await client.waitFor(is('entities', (m) => m.remove.includes(entity('ch1'))));

    client.clear();
    await api(`/api/devices/${deviceId}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled: true }),
    });
    await client.waitFor(is('device-status', (m) => m.deviceId === deviceId && m.status === 'ok'));
    expect(server.state.get(entity('ch1'))?.availability.online).toBe(true);

    client.send({
      type: 'command',
      id: 'after',
      command: { entityId: entity('ch1'), capability: 'mute', action: 'toggle' },
    });
    await client.waitFor(is('command-result', (m) => m.id === 'after' && m.ok));
  });

  it('reports a device it cannot reach as offline and refuses its commands', async () => {
    client.clear();
    await api(`/api/devices/${deviceId}`, {
      method: 'PUT',
      body: JSON.stringify({ config: { channels: 2, sources: 3, latencyMs: 100, offline: true } }),
    });
    await client.waitFor(
      is('device-status', (m) => m.deviceId === deviceId && m.status === 'connection_failure'),
    );
    await client.waitFor(is('availability', (m) => m.entities[entity('ch1')]?.online === false));

    client.send({
      type: 'command',
      id: 'off',
      command: { entityId: entity('ch1'), capability: 'mute', action: 'toggle' },
    });
    const result = await client.waitFor(is('command-result', (m) => m.id === 'off'));
    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });

    await api(`/api/devices/${deviceId}`, {
      method: 'PUT',
      body: JSON.stringify({ config: { channels: 2, sources: 3, latencyMs: 100, offline: false } }),
    });
    await client.waitFor(is('device-status', (m) => m.deviceId === deviceId && m.status === 'ok'));
  });

  it('validates device config through the REST API', async () => {
    const bad = await api('/api/devices', {
      method: 'POST',
      body: JSON.stringify({ driverId: 'simulator', config: { channels: 99 } }),
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ fields: { channels: 'must be between 1 and 32' } });

    const unknown = await api('/api/devices', {
      method: 'POST',
      body: JSON.stringify({ driverId: 'nope' }),
    });
    expect(unknown.status).toBe(400);
  });

  it('gives every device a name of its own', async () => {
    const add = (label: string) =>
      api('/api/devices', {
        method: 'POST',
        body: JSON.stringify({ driverId: 'simulator', label, enabled: false }),
      });
    const taken = { label: expect.stringContaining('already has this name') as string };
    expect(await add('sim MIXER!')).toMatchObject({ status: 400, body: { fields: taken } });
    expect((await add('Enlighten')).status).toBe(400);

    const first = (await add('')).body as { id: string; label: string };
    const second = (await add('')).body as { id: string; label: string };
    expect(second.label).toBe(`${first.label} 2`);
    const rename = (label: string) =>
      api(`/api/devices/${second.id}`, { method: 'PUT', body: JSON.stringify({ label }) });
    expect(await rename('Sim mixer')).toMatchObject({ status: 400, body: { fields: taken } });
    expect((await rename(second.label.toUpperCase())).status).toBe(200);

    expect(await api(`/api/devices/${first.id}/usage`)).toMatchObject({ status: 200, body: [] });
    expect((await api('/api/devices/nope/usage')).status).toBe(404);
    for (const { id } of [first, second]) await api(`/api/devices/${id}`, { method: 'DELETE' });
  });

  it('gives entities friendly names, rooms and zones that panels see at once', async () => {
    const path = `/api/entities/${encodeURIComponent(entity('ch1'))}`;
    const made = await api('/api/rooms', { method: 'POST', body: '{"name":"Main room"}' });
    expect(made).toMatchObject({ status: 201, body: { id: 'main-room', name: 'Main room' } });
    const zone = await api('/api/rooms/main-room/zones', {
      method: 'POST',
      body: JSON.stringify({ name: 'Stage' }),
    });
    expect(zone).toMatchObject({ status: 201, body: { name: 'Stage', room: 'main-room' } });
    const stage = { id: (zone.body as { id: string }).id, name: 'Stage' };

    client.clear();
    const set = await api(path, {
      method: 'PUT',
      body: JSON.stringify({ name: 'Pastor mic', zone: stage.id }),
    });
    expect(set).toMatchObject({
      status: 200,
      body: { name: 'Pastor mic', room: 'main-room', zone: stage.id },
    });
    const upsert = await client.waitFor(
      is('entities', (m) => m.upsert.some((s) => s.definition.id === entity('ch1'))),
    );
    expect(upsert.upsert[0]!.definition).toMatchObject({
      name: 'Pastor mic',
      driverName: 'Channel 1',
      room: { id: 'main-room', name: 'Main room' },
      zone: stage,
    });
    await client.waitFor(is('entity-labels-changed'));

    const listed = (await api('/api/entities')).body as {
      rooms: unknown[];
      zones: unknown[];
      entities: { id: string }[];
    };
    expect(listed.zones).toEqual([{ ...stage, room: 'main-room' }]);
    expect(listed.entities.find((e) => e.id === entity('ch1'))).toMatchObject({
      driverName: 'Channel 1',
      name: 'Pastor mic',
      zone: stage.id,
      reported: true,
    });

    // A renamed device keeps them.
    const rename = (label: string) =>
      api(`/api/devices/${deviceId}`, { method: 'PUT', body: JSON.stringify({ label }) });
    await rename('Main mixer');
    expect(server.state.get(entity('ch1'))?.definition.name).toBe('Pastor mic');
    await rename('Sim mixer');

    expect(
      (await api(path, { method: 'PUT', body: JSON.stringify({ zone: 'nope' }) })).status,
    ).toBe(404);
    expect(
      (await api('/api/entities/not-an-id', { method: 'PUT', body: JSON.stringify({}) })).status,
    ).toBe(404);
    expect(
      (await api('/api/rooms/main-room/zones', { method: 'POST', body: '{"name":"stage"}' }))
        .status,
    ).toBe(409);
    const booth = (
      await api('/api/rooms/main-room/zones', { method: 'POST', body: '{"name":"Booth"}' })
    ).body as { id: string };
    const order = await api('/api/rooms/main-room/zones/order', {
      method: 'POST',
      body: JSON.stringify({ ids: [booth.id, stage.id] }),
    });
    expect((order.body as { name: string }[]).map((z) => z.name)).toEqual(['Booth', 'Stage']);
    expect((await api(`/api/zones/${booth.id}`, { method: 'DELETE' })).status).toBe(204);
  });

  it('puts devices in rooms, their entities follow, and the overview shows them', async () => {
    const kids = (await api('/api/rooms', { method: 'POST', body: '{"name":"Kids room"}' }))
      .body as { id: string };
    const place = (body: object) =>
      api(`/api/devices/${deviceId}`, { method: 'PUT', body: JSON.stringify(body) });
    expect((await place({ room: kids.id })).status).toBe(200);
    await expect
      .poll(() => server.state.get(entity('ch2'))?.definition.room)
      .toEqual({ id: kids.id, name: 'Kids room' });
    // ch1 has its own room.
    expect(server.state.get(entity('ch1'))?.definition.room?.id).toBe('main-room');
    const zones = (await api('/api/zones')).body as { id: string }[];
    const wrong = await place({ room: kids.id, zone: zones[0]!.id });
    expect(wrong.status).toBe(400);

    const overview = (await api('/api/overview')).body as {
      rooms: { id: string | null; devices: { id: string }[]; entities: string[] }[];
    };
    expect(overview.rooms.map((r) => r.id)).toEqual(['main-room', kids.id]);
    const kidsCard = overview.rooms.find((r) => r.id === kids.id)!;
    expect(kidsCard.devices.map((d) => d.id)).toEqual([deviceId]);
    expect(kidsCard.entities).toContain(entity('ch2'));
    expect(kidsCard.entities).not.toContain(entity('ch1'));
    expect(overview.rooms[0]!.entities).toContain(entity('ch1'));

    expect(
      (await api(`/api/rooms/${kids.id}`, { method: 'PUT', body: '{"quickActions":["x"]}' }))
        .status,
    ).toBe(400);
    expect(
      await api('/api/rooms/order', {
        method: 'POST',
        body: JSON.stringify({ ids: [kids.id] }),
      }),
    ).toMatchObject({ status: 200, body: [{ id: kids.id }, { id: 'main-room' }] });
    expect((await place({ room: null })).status).toBe(200);
    expect((await api(`/api/rooms/${kids.id}`, { method: 'DELETE' })).status).toBe(204);
  });

  it('carries friendly names and rooms through an export and import', async () => {
    const file = (await api('/api/config/export')).body as ConfigExport;
    expect(file.entities).toMatchObject([
      { device: deviceId, key: 'ch1', name: 'Pastor mic', room: 'main-room' },
    ]);
    expect(file.rooms).toMatchObject([{ id: 'main-room', name: 'Main room' }]);
    const path = `/api/entities/${encodeURIComponent(entity('ch1'))}`;
    await api(path, { method: 'PUT', body: JSON.stringify({ name: null, room: null }) });
    expect(server.state.get(entity('ch1'))?.definition.name).toBe('Channel 1');

    expect(
      (await api('/api/config/import', { method: 'POST', body: JSON.stringify(file) })).status,
    ).toBe(200);
    await client.waitFor(is('device-status', (m) => m.deviceId === deviceId && m.status === 'ok'));
    await expect
      .poll(() => server.state.get(entity('ch1'))?.definition)
      .toMatchObject({ name: 'Pastor mic', zone: { name: 'Stage' } });
    // An entity on a device that isn't in the file can't be imported.
    const bad = await api('/api/config/import', {
      method: 'POST',
      body: JSON.stringify({ ...file, entities: [{ device: 'nope', key: 'ch1', name: 'x' }] }),
    });
    expect(bad).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining('no device') },
    });
    await api(path, { method: 'PUT', body: JSON.stringify({ name: null, room: null }) });
    expect((await api('/api/rooms/main-room', { method: 'DELETE' })).status).toBe(204);
  });

  it('exports and re-imports the configuration', async () => {
    const exported = await api('/api/config/export');
    expect(exported.body).toMatchObject({
      format: 'enlighten-config',
      devices: [{ id: deviceId, driverId: 'simulator', label: 'Sim mixer' }],
    });

    const imported = await api('/api/config/import', {
      method: 'POST',
      body: JSON.stringify(exported.body),
    });
    expect(imported.body).toEqual({ ok: true, devices: 1, missingSecrets: [] });
    await client.waitFor(is('device-status', (m) => m.deviceId === deviceId && m.status === 'ok'));
  });

  it('keeps passwords over an import, and says which are missing', async () => {
    const created = await api('/api/devices', {
      method: 'POST',
      body: JSON.stringify({
        driverId: 'generic-http',
        label: 'Web thing',
        enabled: false,
        config: { baseUrl: 'http://127.0.0.1:9' },
        secrets: { password: 'pw' },
      }),
    });
    expect(created.status).toBe(201);
    const { id } = created.body as { id: string };
    const file = (await api('/api/config/export')).body as ConfigExport;
    const load = (data: ConfigExport) =>
      api('/api/config/import', { method: 'POST', body: JSON.stringify(data) });

    expect((await load(file)).body).toMatchObject({ missingSecrets: [] });
    expect(server.config.getSecrets(id)).toMatchObject({ password: 'pw' });

    // As on a new server, which has never had the password.
    await api(`/api/devices/${id}`, { method: 'DELETE' });
    expect((await load(file)).body).toMatchObject({
      devices: 2,
      missingSecrets: [{ id, label: 'Web thing', secrets: ['password'] }],
    });
    await api(`/api/devices/${id}`, { method: 'DELETE' });
  });

  it('refuses an import it cannot use without stopping anything', async () => {
    const file = (await api('/api/config/export')).body as ConfigExport;
    const load = (devices: ConfigExport['devices']) =>
      api('/api/config/import', { method: 'POST', body: JSON.stringify({ ...file, devices }) });
    const running = server.devices.targetFor(deviceId);
    expect(running).toBeDefined();
    const [device] = file.devices;

    expect(await load([device!, device!])).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining('two devices have the id') as string },
    });
    expect(
      await load([{ ...device!, config: { ...device!.config, channels: 'many' } }]),
    ).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining('Sim mixer: "channels" must be a number') as string },
    });
    expect(server.devices.targetFor(deviceId)).toBe(running);
  });

  it('starts the devices again when an import fails', async () => {
    const file = (await api('/api/config/export')).body;
    const before = server.devices.targetFor(deviceId);
    const failing = vi.spyOn(server.config, 'importConfig').mockImplementation(() => {
      throw new Error('disk full');
    });
    try {
      const result = await api('/api/config/import', {
        method: 'POST',
        body: JSON.stringify(file),
      });
      expect(result.status).toBe(500);
    } finally {
      failing.mockRestore();
    }
    const after = server.devices.targetFor(deviceId);
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
    await expect.poll(() => server.state.get(entity('ch1'))?.availability.online).toBe(true);
  });

  it('removes a device and its entities', async () => {
    client.clear();
    const removed = await api(`/api/devices/${deviceId}`, { method: 'DELETE' });
    expect(removed.status).toBe(204);
    await client.waitFor(is('entities', (m) => m.remove.includes(entity('ch1'))));
    expect((await api('/api/devices')).body).toEqual([]);
  });
});
