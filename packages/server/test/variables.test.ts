/**
 * Variables end to end: defined over REST by an admin, changed by commands over the WebSocket,
 * refused for panels and people their rule leaves out, and named in config as `variable.<id>`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PairingStatus, PanelInfo, VariableInfo } from '@enlighten/core';
import type { ConfigExport } from '../src/db/config-store.ts';
import { Http, is, setUpAdmin, startServer, TestClient, type RunningServer } from './helpers.ts';

describe('variables over the API', () => {
  let running: RunningServer;
  let dir: string;
  let admin: Http;
  let tech: Http;
  let tablet: Http;
  let panel: PanelInfo;
  const entity = (id: string) => `example-church/main-room/enlighten/variable.${id}`;
  let commands = 0;
  const command = async (
    socket: TestClient,
    id: string,
    capability: string,
    action: string,
    params: object,
  ) => {
    const commandId = `c${++commands}`;
    socket.send({
      type: 'command',
      id: commandId,
      command: { entityId: entity(id), capability, action, params },
    });
    return socket.waitFor(is('command-result', (m) => m.id === commandId));
  };

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'enlighten-variables-'));
    mkdirSync(path.join(dir, 'automations'), { recursive: true });
    mkdirSync(path.join(dir, 'main'), { recursive: true });
    writeFileSync(
      path.join(dir, 'automations', 'walk_in.yaml'),
      [
        'alias: Walk-in',
        'triggers: [{ trigger: state, entity: variable.walk_in, to: "on" }]',
        'actions: []',
        '',
      ].join('\n'),
    );
    writeFileSync(
      path.join(dir, 'main', 'dashboard.yaml'),
      [
        'title: Main',
        'pages:',
        '  - id: home',
        '    title: Home',
        '    widgets:',
        '      - { type: toggle, entity: variable.walk_in, at: [1, 1, 2, 1] }',
        '',
      ].join('\n'),
    );
    running = await startServer({ dashboardsDir: dir });
    admin = new Http(running.base);
    await setUpAdmin(admin);
    await admin.post('/api/users', {
      username: 'tech',
      role: 'technician',
      password: 'tech-password',
    });
    tech = new Http(running.base);
    await tech.post('/api/auth/login', { username: 'tech', password: 'tech-password' });
    tablet = new Http(running.base);
    const started = await tablet.post('/api/pairing');
    const { code } = started.body as Extract<PairingStatus, { status: 'pending' }>;
    panel = (await admin.post('/api/panels', { code, name: 'Booth' })).body as PanelInfo;
    await tablet.get('/api/pairing');
  });

  afterAll(async () => {
    await running?.server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('are defined by admins only', async () => {
    const created = await admin.post('/api/variables', {
      id: 'walk_in',
      name: 'Walk-in music',
      type: 'boolean',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      id: 'walk_in',
      change: 'anyone',
      value: false,
      entityId: entity('walk_in'),
      formerIds: [],
    });
    expect((await tech.get('/api/variables')).status).toBe(403);
    expect(
      (await tablet.post('/api/variables', { id: 'x', name: 'X', type: 'boolean' })).status,
    ).toBe(403);
    expect(
      (await admin.post('/api/variables', { id: 'walk_in', name: 'Again', type: 'boolean' }))
        .status,
    ).toBe(409);
    const bad = await admin.post('/api/variables', {
      id: 'n',
      name: 'N',
      type: 'number',
      min: 2,
      max: 1,
    });
    expect(bad).toMatchObject({ status: 400, body: { error: expect.stringContaining('minimum') } });
    expect(
      (await admin.put('/api/variables/nope', { id: 'nope', name: 'N', type: 'boolean' })).status,
    ).toBe(404);
  });

  it('show where they are used, and become references config can use', async () => {
    expect(running.server.dashboards!.issues().issues).toEqual([]);
    const usage = await admin.get('/api/variables/walk_in/usage');
    expect(usage.body).toEqual(
      expect.arrayContaining([
        { kind: 'dashboard', name: 'Main' },
        { kind: 'automation', name: 'Walk-in' },
      ]),
    );
    expect(running.server.automations!.issues().issues).toEqual([]);
    const refs = (await admin.get('/api/automation-editor/refs')).body as { ref: string }[];
    expect(refs.map((r) => r.ref)).toContain('variable.walk_in');
  });

  it('refuse changes from panels and people their rule leaves out, and say so', async () => {
    const created = await admin.post('/api/variables', {
      id: 'service_type',
      name: 'Service type',
      type: 'choice',
      options: ['Sunday', 'Youth'],
      change: 'technicians',
    });
    expect(created.status).toBe(201);
    const booth = await TestClient.connect(running.wsUrl, { http: tablet });
    const readOnly = await booth.waitFor(is('read-only'));
    expect(readOnly.entities).toEqual({ [entity('service_type')]: 'Technicians only' });
    const refused = await command(booth, 'service_type', 'source-select', 'select', {
      option: 'Youth',
    });
    expect(refused).toMatchObject({
      ok: false,
      error: {
        code: 'not_allowed',
        message: 'Only technicians who are signed in can change Service type',
      },
    });
    // Anyone may change the walk-in switch.
    expect(await command(booth, 'walk_in', 'switch', 'toggle', {})).toMatchObject({ ok: true });

    const person = await TestClient.connect(running.wsUrl, { http: tech });
    await person.waitFor(is('welcome'));
    person.send({ type: 'subscribe', entities: [entity('service_type')] });
    await person.waitFor(is('snapshot'));
    expect(person.messages.some((m) => m.type === 'read-only')).toBe(false);
    expect(
      await command(person, 'service_type', 'source-select', 'select', { option: 'Youth' }),
    ).toMatchObject({ ok: true });
    await person.waitFor(
      is(
        'state',
        (m) =>
          m.entityId === entity('service_type') &&
          (m.state as { selected: string }).selected === 'Youth',
      ),
    );

    // Narrowing the rule to the booth panel tells it at once.
    booth.clear();
    const narrowed = await admin.put('/api/variables/service_type', {
      id: 'service_type',
      name: 'Service type',
      type: 'choice',
      options: ['Sunday', 'Youth'],
      change: 'panels',
      panels: [panel.name],
    });
    expect(narrowed).toMatchObject({ status: 200, body: { value: 'Youth' } });
    await booth.waitFor(is('variables-changed'));
    expect((await booth.waitFor(is('read-only'))).entities).toEqual({});
    expect(
      await command(booth, 'service_type', 'source-select', 'select', { option: 'Sunday' }),
    ).toMatchObject({ ok: true });
    expect(
      await command(person, 'service_type', 'source-select', 'select', { option: 'Youth' }),
    ).toMatchObject({
      ok: false,
      error: { code: 'not_allowed' },
    });
    booth.close();
    person.close();
  });

  it('rename, reorder and delete', async () => {
    const renamed = await admin.put('/api/variables/walk_in', {
      id: 'walk_in_music',
      name: 'Walk-in music',
      type: 'boolean',
    });
    expect(renamed).toMatchObject({ status: 200, body: { formerIds: ['walk_in'], value: true } });
    // Config that says variable.walk_in still finds it.
    expect(running.server.automations!.issues().issues).toEqual([]);
    expect((await admin.get('/api/variables/walk_in_music/usage')).body).toContainEqual({
      kind: 'automation',
      name: 'Walk-in',
    });
    const order = await admin.post('/api/variables/order', {
      ids: ['service_type', 'walk_in_music'],
    });
    expect((order.body as VariableInfo[]).map((v) => v.id)).toEqual([
      'service_type',
      'walk_in_music',
    ]);
    expect((await admin.post('/api/variables/order', { ids: ['nope'] })).status).toBe(404);

    const file = (await admin.get('/api/config/export')).body as ConfigExport;
    expect(file.variables?.map((v) => v.id)).toEqual(['service_type', 'walk_in_music']);

    expect((await admin.delete('/api/variables/walk_in_music')).status).toBe(204);
    expect(running.server.state.get(entity('walk_in_music'))).toBeUndefined();
    expect(running.server.automations!.issues().issues).not.toEqual([]);
    expect((await admin.delete('/api/variables/walk_in_music')).status).toBe(404);

    const imported = await admin.post('/api/config/import', file);
    expect(imported.status).toBe(200);
    expect(((await admin.get('/api/variables')).body as VariableInfo[]).map((v) => v.id)).toEqual([
      'service_type',
      'walk_in_music',
    ]);
    expect(running.server.state.get(entity('walk_in_music'))?.state.switch).toEqual({ on: true });
  });
});
