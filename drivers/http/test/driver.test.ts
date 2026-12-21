/** The HTTP driver against a local web server. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DriverContext, DriverInstance, LocalCommand } from '@enlighten/core';
import { createHttpDriver } from '../src/index.ts';

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function recordingContext() {
  const record = { state: new Map<string, unknown>(), lost: [] as string[] };
  const ctx: DriverContext = {
    deviceId: 'web',
    log: () => {},
    updateStatus: () => {},
    setEntities: () => {},
    updateState: (key, _capability, state) => record.state.set(key, state),
    setEntityAvailability: () => {},
    publishTelemetry: () => {},
    emitEvent: () => {},
    connectionLost: (reason) => record.lost.push(reason),
  };
  return { ctx, record };
}

const request = (
  params: Extract<LocalCommand, { capability: 'http' }>['params'],
): LocalCommand => ({
  entity: 'http',
  capability: 'http',
  action: 'request',
  params,
});

describe('HTTP driver', () => {
  let server: http.Server;
  let base: string;
  let seen: Seen[];
  let status: number;
  let healthy: boolean;
  let driver: DriverInstance | undefined;

  beforeEach(async () => {
    seen = [];
    status = 200;
    healthy = true;
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
        if (req.url === '/api/health') res.writeHead(healthy ? 204 : 503).end();
        else if (req.url === '/api/slow') setTimeout(() => res.end('late'), 2_000);
        else res.writeHead(status).end('done');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });

  afterEach(async () => {
    await driver?.destroy();
    driver = undefined;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('sends the request the command describes, with the login', async () => {
    const { ctx, record } = recordingContext();
    driver = createHttpDriver(ctx);
    await driver.init(
      { baseUrl: base, username: 'tech', timeout: 4, healthPath: '' },
      {
        password: 'pw',
      },
    );
    await driver.handleCommand(
      request({ method: 'PUT', path: '/scenes/2', query: { fade: 3 }, body: { on: true } }),
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      method: 'PUT',
      url: '/api/scenes/2?fade=3',
      body: '{"on":true}',
    });
    expect(seen[0]!.headers.authorization).toBe(
      `Basic ${Buffer.from('tech:pw').toString('base64')}`,
    );
    expect(record.state.get('last-response')).toEqual({
      value: 'PUT /api/scenes/2: 200 OK',
      severity: 'ok',
    });
  });

  it('fails a command the device refuses, with its status', async () => {
    const { ctx, record } = recordingContext();
    driver = createHttpDriver(ctx);
    await driver.init({ baseUrl: base, timeout: 4, healthPath: '' }, {});
    status = 404;
    await expect(driver.handleCommand(request({ path: '/missing' }))).rejects.toMatchObject({
      code: 'device_error',
      message: 'GET /api/missing: 404 Not Found',
    });
    expect(record.state.get('last-response')).toMatchObject({ severity: 'warning' });
  });

  it('gives up on a device that does not answer in time', async () => {
    const { ctx } = recordingContext();
    driver = createHttpDriver(ctx);
    await driver.init({ baseUrl: base, timeout: 0.5, healthPath: '' }, {});
    await expect(driver.handleCommand(request({ path: '/slow' }))).rejects.toMatchObject({
      code: 'timeout',
    });
  });

  it('checks health on connect and while connected', async () => {
    const { ctx, record } = recordingContext();
    driver = createHttpDriver(ctx, { healthIntervalMs: 50 });
    healthy = false;
    await expect(
      driver.init({ baseUrl: base, timeout: 4, healthPath: '/health' }, {}),
    ).rejects.toMatchObject({ code: 'device_error' });
    await driver.destroy();

    healthy = true;
    await driver.init({ baseUrl: base, timeout: 4, healthPath: '/health' }, {});
    healthy = false;
    await new Promise((r) => setTimeout(r, 200));
    expect(record.lost[0]).toMatch(/Health check failed: GET \/api\/health: 503/);
  });
});
