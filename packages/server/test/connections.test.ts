/** Connections that die without closing, and what a client that was away can tell it missed. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { until } from '@enlighten/driver-kit/testing';
import { Http, is, setUpAdmin, startServer, TestClient, type RunningServer } from './helpers.ts';

describe('client connections', () => {
  let running: RunningServer;
  let dir: string | undefined;

  afterEach(async () => {
    await running.server.close();
    if (dir) await rm(dir, { recursive: true });
    dir = undefined;
  });

  it('drops a client that stops answering pings, and keeps one that answers', async () => {
    running = await startServer({ clientPingMs: 60 });
    const http = new Http(running.base);
    await setUpAdmin(http);
    const good = await TestClient.connect(running.wsUrl, { http });
    let goodClosed = false;
    void good.closed.then(() => (goodClosed = true));

    const gone = new WebSocket(running.wsUrl, {
      headers: { cookie: http.cookieHeader },
      autoPong: false,
    });
    let code: number | undefined;
    gone.on('close', (c) => (code = c));
    await until(() => code !== undefined);
    expect(code).toBe(1006);

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(goodClosed).toBe(false);
    good.close();
  });

  it('greets with a config version that changes when dashboards do', async () => {
    dir = await mkdtemp(join(tmpdir(), 'enlighten-config-'));
    running = await startServer({ dashboardsDir: dir });
    const http = new Http(running.base);
    await setUpAdmin(http);
    const version = async () => {
      const client = await TestClient.connect(running.wsUrl, { http });
      const { configVersion } = await client.waitFor(is('welcome'));
      client.close();
      return configVersion;
    };
    const before = await version();
    expect(await version()).toBe(before);

    const watching = await TestClient.connect(running.wsUrl, { http });
    await watching.waitFor(is('welcome'));
    await mkdir(join(dir, 'main'));
    await writeFile(
      join(dir, 'main', 'dashboard.yaml'),
      'title: Main\npages: [{ id: a, title: A, widgets: [] }]\n',
    );
    const changed = await watching.waitFor(is('dashboards-changed'), 8_000);
    expect(changed.configVersion).not.toBe(before);
    watching.close();
    expect(await version()).not.toBe(before);
  });
});
