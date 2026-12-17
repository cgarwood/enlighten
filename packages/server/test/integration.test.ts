/**
 * End-to-end: the real server with the simulator driver in its own process, driven through
 * the WebSocket API and the REST API exactly as the web app uses them.
 */
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { EntityId, EntitySnapshot, ServerMessage } from '@enlighten/core';
import { createServer, type EnlightenServer } from '../src/app.ts';

/** A WebSocket client that records messages and can wait for a matching one. */
class TestClient {
  readonly messages: ServerMessage[] = [];
  readonly #socket: WebSocket;
  #waiters: { match: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString()) as ServerMessage;
      this.messages.push(message);
      this.#waiters = this.#waiters.filter((w) => {
        if (!w.match(message)) return true;
        w.resolve(message);
        return false;
      });
    });
  }

  static async connect(url: string): Promise<TestClient> {
    const socket = new WebSocket(url);
    const client = new TestClient(socket);
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    return client;
  }

  send(message: unknown): void {
    this.#socket.send(JSON.stringify(message));
  }

  /** Resolve with the first message (already received or future) that matches. */
  waitFor<T extends ServerMessage>(
    match: (m: ServerMessage) => m is T,
    timeoutMs?: number,
  ): Promise<T>;
  waitFor(match: (m: ServerMessage) => boolean, timeoutMs?: number): Promise<ServerMessage>;
  waitFor(match: (m: ServerMessage) => boolean, timeoutMs = 5_000): Promise<ServerMessage> {
    const existing = this.messages.find(match);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for message')), timeoutMs);
      this.#waiters.push({
        match,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  }

  /** Forget messages received so far, so later waits only see new ones. */
  clear(): void {
    this.messages.length = 0;
  }

  close(): void {
    this.#socket.close();
  }
}

type Msg<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;
const is =
  <T extends ServerMessage['type']>(type: T, extra: (m: Msg<T>) => boolean = () => true) =>
  (m: ServerMessage): m is Msg<T> =>
    m.type === type && extra(m as Msg<T>);

describe('server with the simulator driver', () => {
  let server: EnlightenServer;
  let base: string;
  let wsUrl: string;
  let deviceId: string;
  let client: TestClient;
  const entity = (key: string): EntityId =>
    `example-church/main-auditorium/${deviceId}/${key}`;

  const api = async (path: string, init?: RequestInit) => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: init?.body ? { 'content-type': 'application/json' } : {},
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as unknown) : undefined };
  };

  beforeAll(async () => {
    server = await createServer({
      dbPath: ':memory:',
      siteName: 'Example Church',
      roomName: 'Main Auditorium',
      logLevel: 'silent',
      commandTimeoutMs: 2_000,
    });
    await server.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = server.app.server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;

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

    client = await TestClient.connect(wsUrl);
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
      room: { id: 'main-auditorium', name: 'Main Auditorium' },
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
    const quiet = await TestClient.connect(wsUrl);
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
    expect(imported.body).toEqual({ ok: true, devices: 1 });
    await client.waitFor(is('device-status', (m) => m.deviceId === deviceId && m.status === 'ok'));
  });

  it('removes a device and its entities', async () => {
    client.clear();
    const removed = await api(`/api/devices/${deviceId}`, { method: 'DELETE' });
    expect(removed.status).toBe(204);
    await client.waitFor(is('entities', (m) => m.remove.includes(entity('ch1'))));
    expect((await api('/api/devices')).body).toEqual([]);
  });
});
