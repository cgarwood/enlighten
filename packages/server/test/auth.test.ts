/**
 * Accounts, sign-in and panel adoption, end to end over HTTP and WebSocket, the way a browser
 * and a wall tablet use them.
 */
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthStatus, PairingStatus, PanelInfo, UserInfo } from '@enlighten/core';
import { CLOSE_UNAUTHORIZED } from '../src/auth/principal.ts';
import { Http, is, setUpAdmin, startServer, TestClient, type RunningServer } from './helpers.ts';

describe('accounts and panels', () => {
  let running: RunningServer;
  let admin: Http;
  const http = () => new Http(running.base);

  beforeAll(async () => {
    running = await startServer();
    admin = http();
  });
  afterAll(() => running?.server.close());

  it('starts locked: setup required, API and live connection refused', async () => {
    const anonymous = http();
    expect((await anonymous.get('/api/auth/status')).body).toEqual({
      setupRequired: true,
      principal: null,
    });
    expect((await anonymous.get('/api/health')).status).toBe(200);
    expect((await anonymous.get('/api/devices')).status).toBe(401);
    expect((await anonymous.get('/api/settings')).status).toBe(401);

    const socket = await TestClient.connect(running.wsUrl);
    expect(await socket.closed).toEqual({ code: CLOSE_UNAUTHORIZED, reason: 'Sign in first' });
  });

  it('refuses however the URL is written', async () => {
    // Sent raw: fetch would tidy these up before sending them.
    const { hostname, port } = new URL(running.base);
    const status = (method: string, target: string, headers: string[] = [], body = '') =>
      new Promise<number>((resolve, reject) => {
        const socket = net.connect(Number(port), hostname);
        let reply = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => (reply += chunk));
        socket.on('error', reject);
        socket.on('close', () => resolve(Number(reply.split(' ')[1])));
        const lines = [
          `${method} ${target} HTTP/1.1`,
          `Host: ${hostname}:${port}`,
          'Connection: close',
          'Content-Type: application/json',
          `Content-Length: ${Buffer.byteLength(body)}`,
          ...headers,
        ];
        socket.write(`${lines.join('\r\n')}\r\n\r\n${body}`);
      });
    const intruder = JSON.stringify({ username: 'evil', role: 'admin', password: 'evil-password' });
    for (const path of ['/api/users', '/%61pi/users', '/%61%70%69/users', '/api/%75sers']) {
      expect(await status('GET', path), path).toBe(401);
      expect(await status('GET', `http://elsewhere${path}`), path).toBe(401);
      expect(await status('POST', path, [], intruder), path).toBe(401);
      expect(await status('POST', path, ['Origin: http://evil.example'], intruder), path).toBe(403);
    }
    expect(await status('GET', '/%61pi/config/export?includeSecrets=true')).toBe(401);
    expect(await status('GET', '/api/no-such-route')).toBe(401);
    expect(running.server.auth.userCount()).toBe(0);
  });

  it('creates the first admin only once', async () => {
    const created = await admin.post('/api/auth/setup', {
      username: 'admin',
      displayName: 'Sound booth',
      password: 'admin-password',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      setupRequired: false,
      principal: { kind: 'user', user: { username: 'admin', role: 'admin' } },
    });
    expect(created.headers.getSetCookie()[0]).toMatch(
      /^enlighten_session=[^;]+;.*HttpOnly; SameSite=Lax/,
    );
    expect((await admin.get('/api/devices')).status).toBe(200);

    const again = await http().post('/api/auth/setup', {
      username: 'intruder',
      password: 'admin-password',
    });
    expect(again.status).toBe(409);
  });

  it('signs a technician in and out; technicians run panels but not admin pages', async () => {
    const created = await admin.post('/api/users', {
      username: 'tech',
      role: 'technician',
      password: 'tech-password',
    });
    expect(created.status).toBe(201);

    const tech = http();
    expect(
      (await tech.post('/api/auth/login', { username: 'tech', password: 'nope' })).status,
    ).toBe(401);
    const login = await tech.post('/api/auth/login', {
      username: 'TECH',
      password: 'tech-password',
    });
    expect(login.status).toBe(200);
    expect((await tech.get('/api/devices')).status).toBe(403);
    expect((await tech.get('/api/settings')).status).toBe(200);

    const socket = await TestClient.connect(running.wsUrl, { http: tech });
    await socket.waitFor(is('welcome'));

    // Signing out ends the session and closes its live connection.
    expect((await tech.post('/api/auth/logout')).status).toBe(204);
    expect((await socket.closed).code).toBe(CLOSE_UNAUTHORIZED);
    expect(((await tech.get('/api/auth/status')).body as AuthStatus).principal).toBeNull();
  });

  it('lets a user change their own password, which signs out their other sessions', async () => {
    const phone = http();
    const laptop = http();
    await phone.post('/api/auth/login', { username: 'tech', password: 'tech-password' });
    await laptop.post('/api/auth/login', { username: 'tech', password: 'tech-password' });

    const wrong = await phone.post('/api/auth/password', {
      currentPassword: 'nope',
      newPassword: 'new-password',
    });
    expect(wrong.status).toBe(403);
    const short = await phone.post('/api/auth/password', {
      currentPassword: 'tech-password',
      newPassword: 'short',
    });
    expect(short.body).toMatchObject({ fields: { newPassword: expect.any(String) } });

    const changed = await phone.post('/api/auth/password', {
      currentPassword: 'tech-password',
      newPassword: 'new-password',
    });
    expect(changed.status).toBe(204);
    expect((await phone.get('/api/settings')).status).toBe(200);
    expect((await laptop.get('/api/settings')).status).toBe(401);
  });

  it('closes a user’s connections when an admin disables them', async () => {
    const tech = http();
    await tech.post('/api/auth/login', { username: 'tech', password: 'new-password' });
    const socket = await TestClient.connect(running.wsUrl, { http: tech });
    await socket.waitFor(is('welcome'));

    const users = (await admin.get('/api/users')).body as UserInfo[];
    const techUser = users.find((u) => u.username === 'tech')!;
    await admin.put(`/api/users/${techUser.id}`, { disabled: true });
    expect((await socket.closed).code).toBe(CLOSE_UNAUTHORIZED);
    expect(
      (await http().post('/api/auth/login', { username: 'tech', password: 'new-password' })).status,
    ).toBe(401);
  });

  it('keeps the last admin', async () => {
    const users = (await admin.get('/api/users')).body as UserInfo[];
    const me = users.find((u) => u.username === 'admin')!;
    expect((await admin.delete(`/api/users/${me.id}`)).status).toBe(409);
    expect((await admin.put(`/api/users/${me.id}`, { role: 'technician' })).status).toBe(409);
  });

  it('refuses state-changing requests and live connections from other sites', async () => {
    const foreign = await admin.request(
      'POST',
      '/api/users',
      { username: 'evil', role: 'admin', password: 'evil-password' },
      { origin: 'http://evil.example' },
    );
    expect(foreign.status).toBe(403);
    // The same host on another port is another origin, though the same "site" for cookies.
    const otherPort = await admin.request('DELETE', '/api/devices/x', undefined, {
      origin: 'http://127.0.0.1:1',
    });
    expect(otherPort.status).toBe(403);
    const sameOrigin = await admin.request('GET', '/api/users', undefined, {
      origin: running.base,
    });
    expect(sameOrigin.status).toBe(200);

    await expect(
      TestClient.connect(running.wsUrl, { http: admin, origin: 'http://evil.example' }),
    ).rejects.toThrow(/refused: 403/);
    const own = await TestClient.connect(running.wsUrl, { http: admin, origin: running.base });
    await own.waitFor(is('welcome'));
    own.close();
  });

  it('adopts a tablet with the code it shows, and removing it disconnects it', async () => {
    const tablet = http();
    const started = await tablet.post('/api/pairing');
    expect(started.status).toBe(201);
    const { code } = started.body as Extract<PairingStatus, { status: 'pending' }>;
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect((await tablet.get('/api/pairing')).body).toMatchObject({ status: 'pending', code });
    // Waiting isn't signed in.
    expect((await tablet.get('/api/settings')).status).toBe(401);

    const pending = (await admin.get('/api/pairings')).body as unknown[];
    expect(pending).toHaveLength(1);
    expect(pending[0]).not.toHaveProperty('code');

    expect((await admin.post('/api/panels', { code: 'AAAA-AAAA', name: 'X' })).status).toBe(404);
    const adopted = await admin.post('/api/panels', { code, name: 'Booth left' });
    expect(adopted.status).toBe(201);
    const panel = adopted.body as PanelInfo;

    expect((await tablet.get('/api/pairing')).body).toEqual({
      status: 'adopted',
      panel: { id: panel.id, name: 'Booth left' },
    });
    expect(tablet.cookies.has('enlighten_panel')).toBe(true);
    expect(tablet.cookies.has('enlighten_pairing')).toBe(false);
    expect((await tablet.get('/api/auth/status')).body).toMatchObject({
      principal: { kind: 'panel', panel: { id: panel.id, name: 'Booth left' } },
    });
    expect((await tablet.get('/api/devices')).status).toBe(403);
    expect((await tablet.post('/api/auth/password', {})).status).toBe(403);

    const socket = await TestClient.connect(running.wsUrl, { http: tablet });
    await socket.waitFor(is('welcome'));
    const panels = (await admin.get('/api/panels')).body as PanelInfo[];
    expect(panels).toMatchObject([
      { id: panel.id, connected: true, lastSeenAt: expect.any(Number) },
    ]);

    expect(
      (await admin.put(`/api/panels/${panel.id}`, { name: 'Booth right' })).body,
    ).toMatchObject({ name: 'Booth right' });
    // A home room, which the panel's start page goes by.
    expect((await admin.put(`/api/panels/${panel.id}`, { room: 'nope' })).status).toBe(404);
    await admin.post('/api/rooms', { name: 'Kids room' });
    expect((await admin.put(`/api/panels/${panel.id}`, { room: 'kids-room' })).body).toMatchObject({
      name: 'Booth right',
      room: 'kids-room',
    });
    expect((await tablet.get('/api/auth/status')).body).toMatchObject({
      principal: { kind: 'panel', panel: { room: 'kids-room' } },
    });
    expect((await tablet.get('/api/overview')).status).toBe(200);

    // What locks it is the panel's own, and its PIN opens only it, leaving the variable alone.
    expect(panels[0]).not.toHaveProperty('lock');
    const lockBy = (entity: string, more = {}) =>
      admin.put(`/api/panels/${panel.id}`, { lock: { when: { entity, is: true }, ...more } });
    expect((await lockBy('enlighten/variable.main_locked')).status).toBe(400);
    const variable = { id: 'main_locked', name: 'Main locked', type: 'boolean', initial: true };
    expect((await admin.post('/api/variables', variable)).status).toBe(201);
    const locked = await lockBy('enlighten/variable.main_locked', { pin: '2468' });
    expect(locked.body).toMatchObject({ lock: { locked: true, hasPin: true, relockMinutes: 15 } });
    expect(JSON.stringify(locked.body)).not.toContain('2468');
    await socket.waitFor((m) => m.type === 'lock' && m.locked);
    expect((await admin.get('/api/variables/main_locked/usage')).body).toEqual([
      { kind: 'panel', name: 'Booth right' },
    ]);
    expect((await tablet.post('/api/panel/unlock', { pin: '1111' })).status).toBe(403);
    expect((await admin.post('/api/panel/unlock', { pin: '2468' })).status).toBe(400);
    expect((await tablet.post('/api/panel/unlock', { pin: '2468' })).status).toBe(204);
    await socket.waitFor((m) => m.type === 'lock' && typeof m.openUntil === 'number');
    expect((await admin.get('/api/variables')).body).toMatchObject([{ value: true }]);
    // Changing the time or the variable's id keeps the PIN and the lock.
    await admin.put('/api/variables/main_locked', { ...variable, id: 'panels_locked' });
    const longer = await lockBy('enlighten/variable.main_locked', { relockMinutes: 60 });
    expect(longer.body).toMatchObject({ lock: { hasPin: true, relockMinutes: 60 } });
    expect((await tablet.post('/api/panel/lock')).status).toBe(204);
    const listed = (await admin.get('/api/panels')).body as PanelInfo[];
    expect(listed[0]!.lock).toMatchObject({ locked: true });
    expect(listed[0]!.lock).not.toHaveProperty('unreadable');

    expect((await admin.delete(`/api/panels/${panel.id}`)).status).toBe(204);
    expect((await socket.closed).code).toBe(CLOSE_UNAUTHORIZED);
    expect(((await tablet.get('/api/auth/status')).body as AuthStatus).principal).toBeNull();
  });

  it('slows down password guessing', async () => {
    const guesser = http();
    let status = 0;
    for (let i = 0; i < 12 && status !== 429; i++) {
      status = (await guesser.post('/api/auth/login', { username: 'admin', password: `guess${i}` }))
        .status;
    }
    expect(status).toBe(429);
    const correct = await guesser.post('/api/auth/login', {
      username: 'admin',
      password: 'admin-password',
    });
    expect(correct.status).toBe(429);
  });
});

describe('the sign-in limit', () => {
  let running: RunningServer;
  const login = (password: string) =>
    new Http(running.base).post('/api/auth/login', { username: 'admin', password });

  beforeAll(async () => {
    running = await startServer();
    await setUpAdmin(new Http(running.base));
  });
  afterAll(() => running?.server.close());

  it('does not count correct passwords', async () => {
    for (let i = 0; i < 12; i++) expect((await login('admin-password')).status).toBe(200);
  });

  it('counts guesses sent all at once', async () => {
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => login(`guess${i}`)));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(10);
    expect(statuses.filter((s) => s === 429)).toHaveLength(30);
  });
});
