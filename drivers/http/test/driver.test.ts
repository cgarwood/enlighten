/** The HTTP driver against a local web server. */
import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DriverInstance, LocalCommand } from '@enlighten/core';
import { closeServer, listenLocally, recordingContext } from '@enlighten/driver-kit/testing';
import { createHttpDriver } from '../src/index.ts';

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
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
    const port = await listenLocally(server);
    base = `http://127.0.0.1:${port}/api`;
  });

  afterEach(async () => {
    await driver?.destroy();
    driver = undefined;
    await closeServer(server);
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
    expect(record.state.get('last-response/status')).toEqual({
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
    expect(record.state.get('last-response/status')).toMatchObject({ severity: 'warning' });
  });

  it('shows a base URL with a login in it as bad config, without the password', async () => {
    const { ctx, record } = recordingContext();
    driver = createHttpDriver(ctx);
    const baseUrl = base.replace('http://', 'http://tech:hunter2@');
    await expect(driver.init({ baseUrl, timeout: 4, healthPath: '' }, {})).rejects.toThrow(
      /user name and password fields/,
    );
    expect(record.statuses.at(-1)).toMatch(/^bad_config: Take the login out/);
    expect(JSON.stringify([record.statuses, record.logs, record.updates])).not.toContain('hunter2');
  });

  it('sends nothing for a path that climbs out of the base URL', async () => {
    const { ctx } = recordingContext();
    driver = createHttpDriver(ctx);
    await driver.init({ baseUrl: base, timeout: 4, healthPath: '' }, { token: 't' });
    await expect(
      driver.handleCommand(request({ path: '/../admin/users/1' })),
    ).rejects.toMatchObject({ code: 'invalid_params' });
    expect(seen).toEqual([]);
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
