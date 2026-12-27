/**
 * What powers a device, end to end: a simulated outlet and a device that answers while its "power"
 * is on, with real driver processes and the REST and WebSocket APIs.
 */
import {
  createServer as createTcpServer,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EntityId } from '@enlighten/core';
import type { ConfigExport } from '../src/db/config-store.ts';
import { builtInDrivers, DriverRegistry } from '../src/drivers/registry.ts';
import { manifest } from './fixtures/tcp-device-driver.ts';
import { Http, is, setUpAdmin, startServer, TestClient, type RunningServer } from './helpers.ts';

/** The device itself. */
class Board {
  #server: Server | undefined;
  readonly #sockets = new Set<Socket>();
  port = 0;

  async on(): Promise<void> {
    const server = createTcpServer((socket) => {
      this.#sockets.add(socket);
      socket.on('error', () => {});
    });
    this.#server = server;
    await new Promise<void>((resolve) => server.listen(this.port, '127.0.0.1', resolve));
    this.port = (server.address() as AddressInfo).port;
  }

  off(): void {
    this.#server?.close();
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
  }
}

describe('what powers a device', () => {
  const board = new Board();
  let running: RunningServer;
  let http: Http;
  let client: TestClient;
  let rack: string;
  let desk: string;

  const add = async (body: Record<string, unknown>) =>
    ((await http.post('/api/devices', body)).body as { id: string }).id;
  const info = async (id: string) =>
    (await http.get(`/api/devices/${id}`)).body as { condition: string; conditionReason?: string };
  const execute = (entityId: EntityId, capability: string, params: Record<string, unknown>) =>
    running.server.router.execute(
      { entityId, capability, action: 'set', params },
      { kind: 'client', connectionId: 'test' },
    );
  const outlet = (state: 'on' | 'off') =>
    execute(running.server.state.entityId(rack, 'projector'), 'power', { state });

  beforeAll(async () => {
    running = await startServer({
      drivers: new DriverRegistry([
        ...builtInDrivers().list(),
        {
          manifest,
          entry: new URL('./fixtures/tcp-device-driver.ts', import.meta.url).href,
        },
      ]),
    });
    http = new Http(running.base);
    await setUpAdmin(http);
    client = await TestClient.connect(running.wsUrl, { http });
    rack = await add({ driverId: 'simulator', label: 'Rack', config: { latencyMs: 0 } });
    await vi.waitFor(async () => expect((await info(rack)).condition).toBe('online'), 8_000);
    expect(await outlet('on')).toEqual({ ok: true });
    await board.on();
    desk = await add({
      driverId: 'tcp-device',
      label: 'Desk',
      config: { port: board.port },
      poweredBy: [`${rack}/projector`],
      startupSeconds: 60,
    });
    await vi.waitFor(async () => expect((await info(desk)).condition).toBe('online'), 8_000);
  }, 30_000);

  afterAll(async () => {
    client?.close();
    board.off();
    await running?.server.close();
  });

  it('is off with its outlet, and connects soon after that comes on', async () => {
    const saw = (condition: string) =>
      client.waitFor(
        is('device-status', (m) => m.deviceId === desk && m.condition === condition),
        10_000,
      );
    client.clear();
    await outlet('off');
    board.off();
    expect(await saw('off')).toMatchObject({ conditionReason: 'Off: Projector' });
    const refused = await execute(running.server.state.entityId(desk, 'ch1'), 'mute', {
      muted: true,
    });
    expect(refused).toMatchObject({
      ok: false,
      error: { code: 'unavailable', message: 'Off: Projector' },
    });

    client.clear();
    await outlet('on');
    await saw('starting');
    await board.on();
    await saw('online');
  }, 30_000);

  it('refuses sources that are unknown, can’t be on or off, or go round in a circle', async () => {
    const power = async (id: string, ...poweredBy: string[]) =>
      http.put(`/api/devices/${id}`, { poweredBy });
    expect((await power(desk, 'nothing/x')).status).toBe(400);
    expect((await power(desk, `${rack}/ch1`)).body).toMatchObject({
      error: '"Channel 1" can’t be on or off',
    });
    expect((await power(desk, `${desk}/ch1`)).status).toBe(400);
    const circle = await power(rack, `${desk}/anything`);
    expect(circle.status).toBe(400);
    expect(circle.body).toMatchObject({ fields: { poweredBy: expect.stringContaining('Desk') } });
  });

  it('is told before removing the outlet, exported, and forgotten with it', async () => {
    expect((await http.get(`/api/devices/${rack}/usage`)).body).toContainEqual({
      kind: 'device',
      name: 'Desk',
    });
    const file = (await http.get('/api/config/export')).body as ConfigExport;
    const exported = file.devices.find((d) => d.id === desk);
    expect(exported).toMatchObject({ poweredBy: [`${rack}/projector`], startupSeconds: 60 });

    // Without the rack in the file, it couldn't be known what powers the desk.
    const partial = { ...file, devices: file.devices.filter((d) => d.id !== rack) };
    expect((await http.post('/api/config/import', partial)).status).toBe(400);
    expect((await http.post('/api/config/import', file)).status).toBe(200);
    expect(await info(desk)).toMatchObject({ poweredBy: [`${rack}/projector`] });

    await http.request('DELETE', `/api/devices/${rack}`);
    expect(await info(desk)).toMatchObject({ poweredBy: [], startupSeconds: 60 });
  });
});
