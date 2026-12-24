import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  VariableDefinitionSchema,
  type CommandOrigin,
  type CommandResult,
  type LocalCommand,
  type UserRole,
  type VariableDefinitionInput,
} from '@enlighten/core';
import { evaluateTemplate, entityView } from '@enlighten/core/dashboard';
import { CommandRouter, type CommandTarget } from '../commands/router.ts';
import { ConfigStore } from '../db/config-store.ts';
import { MIGRATIONS } from '../db/schema.ts';
import { silentLogger } from '../logger.ts';
import { StateStore } from '../state/store.ts';
import { AutomationService } from './service.ts';
import { ServiceLock } from './service-lock.ts';
import { SystemDevice } from './system-device.ts';
import { VariableError, VariableService } from './variables.ts';

const sys = (key: string) => `demo/main/enlighten/${key}`;
const v = (id: string) => sys(`variable.${id}`);

class FakeDevice implements CommandTarget {
  readonly store: StateStore;
  constructor(store: StateStore) {
    this.store = store;
  }
  async sendCommand(command: LocalCommand): Promise<CommandResult> {
    if (`${command.capability}.${command.action}` === 'switch.set') {
      const { on } = command.params as { on: boolean };
      this.store.updateState('mixer', command.entity, 'switch', { on });
    }
    if (`${command.capability}.${command.action}` === 'text.set') {
      const { value } = command.params as { value: string };
      this.store.updateState('mixer', command.entity, 'text', { value });
    }
    return { ok: true };
  }
}

let root: string;
let dbDir: string;
let db: ConfigStore;
let store: StateStore;
let router: CommandRouter;
let lock: ServiceLock;
let variables: VariableService;
let service: AutomationService | undefined;

const roles: Record<string, UserRole> = { admin1: 'admin', tech1: 'technician' };
const panels: Record<string, { id: string; name: string; formerNames?: string[] }> = {
  p1: { id: 'p1', name: 'Booth panel', formerNames: ['Old booth'] },
  p2: { id: 'p2', name: 'Stage panel' },
};

const client = (kind: 'user' | 'panel', id: string): CommandOrigin => ({
  kind: 'client',
  connectionId: `c-${id}`,
  actor: { kind, id, name: kind === 'panel' ? panels[id]!.name : id },
});
const booth = client('panel', 'p1');
const stage = client('panel', 'p2');
const tech = client('user', 'tech1');
const admin = client('user', 'admin1');
const automation: CommandOrigin = { kind: 'automation', automationId: 'script.x' };

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const lines = (...l: string[]) => `${l.join('\n')}\n`;

function openDb() {
  db = new ConfigStore({
    path: path.join(dbDir, 'test.db'),
    defaultSettings: { siteName: 'Demo', roomName: 'Main' },
  });
}

/** The server's side: state store, router (with the lock and variable rules) and services. */
function setup(options: { automations?: boolean } = {}) {
  service?.stop();
  service = undefined;
  store = new StateStore({ site: 'demo', room: 'main' }, silentLogger);
  store.setDeviceEntities('mixer', [
    { key: 'amp', name: 'Amp rack', capabilities: { switch: {} } },
    { key: 'msg', name: 'Stage message', capabilities: { text: {} } },
  ]);
  store.setDeviceStatus('mixer', 'ok');
  store.updateState('mixer', 'amp', 'switch', { on: false });
  store.updateState('mixer', 'msg', 'text', { value: '' });
  const device = new FakeDevice(store);
  const system = new SystemDevice(store);
  lock = new ServiceLock({
    device: system,
    log: silentLogger,
    panel: (id) => panels[id],
    load: () => undefined,
    save: () => {},
  });
  variables = new VariableService({
    store: db.variables,
    device: system,
    log: silentLogger,
    role: (id) => roles[id],
    panel: (id) => panels[id],
  });
  router = new CommandRouter({
    store,
    targetFor: (d) => (d === 'mixer' ? device : d === 'enlighten' ? system : undefined),
    guard: (c, o) => lock.check(c, o) ?? variables.check(c, o),
    timeoutMs: 60_000,
  });
  if (options.automations) {
    service = new AutomationService({
      root,
      store,
      device: system,
      lock,
      execute: (command, origin) => router.execute(command, origin),
      room: () => ({ site: { id: 'demo' }, room: { id: 'main' } }),
      devices: () => [{ id: 'mixer', label: 'Mixer' }],
      loadEnabled: () => undefined,
      saveEnabled: () => {},
      systemAliases: () => variables.aliases(),
      log: silentLogger,
    });
    variables.on('changed', () => service?.reload());
    service.start();
  }
}

const WALK_IN: VariableDefinitionInput = { id: 'walk_in', name: 'Walk-in music', type: 'boolean' };
const ATTENDANCE: VariableDefinitionInput = {
  id: 'attendance',
  name: 'Attendance',
  type: 'number',
  min: 0,
  max: 500,
  step: 1,
};
const SERVICE: VariableDefinitionInput = {
  id: 'service_type',
  name: 'Service type',
  type: 'choice',
  options: ['Sunday', 'Youth', 'Special'],
};
const NOTE: VariableDefinitionInput = { id: 'note', name: 'Note', type: 'text', maxLength: 10 };
const START: VariableDefinitionInput = {
  id: 'start',
  name: 'Service start',
  type: 'datetime',
  hasDate: true,
  hasTime: true,
};

const send = (
  id: string,
  capability: string,
  action: string,
  params: Record<string, unknown> = {},
  origin: CommandOrigin = booth,
) => router.execute({ entityId: v(id), capability, action, params }, origin);

/** A template as an automation or a panel would evaluate it. */
const evaluate = (text: string) => {
  const result = evaluateTemplate(text, {
    entity: (ref) => {
      const id = ref.includes('/') ? ref : sys(ref);
      const snapshot = store.get(id);
      return snapshot ? entityView(snapshot) : null;
    },
  });
  if (!result.ok) throw new Error(result.error);
  return result.value;
};

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'enlighten-vars-'));
  dbDir = mkdtempSync(path.join(tmpdir(), 'enlighten-vars-db-'));
  openDb();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(2026, 11, 20, 12, 0, 0));
});
afterEach(() => {
  service?.stop();
  service = undefined;
  vi.useRealTimers();
  db.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(dbDir, { recursive: true, force: true });
});

describe('variables', () => {
  it('are stored in a table the migrations add', () => {
    const raw = new Database(path.join(dbDir, 'test.db'), { readonly: true });
    expect(raw.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    const columns = (raw.pragma('table_info(variables)') as { name: string }[]).map((c) => c.name);
    raw.close();
    expect(columns).toEqual(
      expect.arrayContaining(['id', 'type', 'settings', 'change', 'value', 'changed_by']),
    );
  });

  it('become entities with the capability of their type and typed values', () => {
    setup();
    for (const def of [WALK_IN, ATTENDANCE, SERVICE, NOTE, START]) variables.create(def);
    expect(store.get(v('walk_in'))?.definition).toMatchObject({
      name: 'Walk-in music',
      capabilities: { switch: {} },
    });
    expect(store.get(v('attendance'))?.definition.capabilities).toEqual({
      number: { min: 0, max: 500, step: 1 },
    });
    expect(store.get(v('service_type'))?.state['source-select']).toEqual({
      selected: 'Sunday',
      options: [
        { id: 'Sunday', label: 'Sunday' },
        { id: 'Youth', label: 'Youth' },
        { id: 'Special', label: 'Special' },
      ],
    });
    // The main value each gives `state()`.
    expect(evaluate("{{ state('variable.walk_in') }}")).toBe(false);
    expect(evaluate("{{ state('variable.attendance') }}")).toBe(0);
    expect(evaluate("{{ state('variable.service_type') }}")).toBe('Sunday');
    expect(evaluate("{{ state('variable.note') }}")).toBe('');
    expect(evaluate("{{ state('variable.start') }}")).toBe(null);
  });

  it('change through the usual actions and compare naturally in templates', async () => {
    setup();
    for (const def of [WALK_IN, ATTENDANCE, SERVICE, NOTE, START]) variables.create(def);
    expect(await send('walk_in', 'switch', 'toggle')).toEqual({ ok: true });
    expect(await send('attendance', 'number', 'set', { value: 120 })).toEqual({ ok: true });
    expect(await send('service_type', 'source-select', 'select', { option: 'Youth' })).toEqual({
      ok: true,
    });
    expect(await send('note', 'text', 'set', { value: 'Hello' })).toEqual({ ok: true });
    expect(await send('start', 'datetime', 'set', { value: '2026-12-27T09:30:00' })).toEqual({
      ok: true,
    });
    expect(evaluate("{{ state('variable.walk_in') == true }}")).toBe(true);
    expect(evaluate("{{ state('variable.attendance') > 50 }}")).toBe(true);
    expect(evaluate("{{ state('variable.attendance') + 5 }}")).toBe(125);
    expect(evaluate("{{ state('variable.service_type') == 'Youth' }}")).toBe(true);
    expect(evaluate("{{ state('variable.note') | upper }}")).toBe('HELLO');
    // Dates and times keep one shape, so they compare as text.
    expect(evaluate("{{ state('variable.start') }}")).toBe('2026-12-27T09:30');
    expect(evaluate("{{ state('variable.start') > '2026-12-27T09:00' }}")).toBe(true);
    expect(evaluate("{{ state('variable.start') < '2026-12-28' }}")).toBe(true);

    const info = variables.get('attendance')!;
    expect(info).toMatchObject({ value: 120, changedBy: 'Booth panel' });
    expect(info.changedAt).toBe(new Date(2026, 11, 20, 12, 0, 0).getTime());
  });

  it('refuse values their settings rule out', async () => {
    setup();
    for (const def of [ATTENDANCE, SERVICE, NOTE, START]) variables.create(def);
    variables.create({ id: 'code', name: 'Code', type: 'text', pattern: '[A-Z]{3}' });
    const refused = (r: CommandResult) =>
      expect(r).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    refused(await send('attendance', 'number', 'set', { value: 501 }));
    refused(await send('service_type', 'source-select', 'select', { option: 'Kids' }));
    refused(await send('note', 'text', 'set', { value: 'far too long a note' }));
    refused(await send('code', 'text', 'set', { value: 'abc' }));
    refused(await send('start', 'datetime', 'set', { value: '09:30' }));
    expect(await send('code', 'text', 'set', { value: 'ABC' })).toEqual({ ok: true });
    // A number snaps to its step.
    expect(await send('attendance', 'number', 'set', { value: 41.6 })).toEqual({ ok: true });
    expect(variables.get('attendance')!.value).toBe(42);
    // The wrong capability never reaches it.
    expect(await send('attendance', 'switch', 'toggle')).toMatchObject({
      ok: false,
      error: { code: 'unsupported' },
    });
  });

  it('let only who their rule names change them; automations always may', async () => {
    setup();
    variables.create({ ...WALK_IN, id: 'anyone' });
    variables.create({ ...WALK_IN, id: 'techs', change: 'technicians' });
    variables.create({ ...WALK_IN, id: 'admins', change: 'admins' });
    variables.create({ ...WALK_IN, id: 'booth', change: 'panels', panels: ['Old booth'] });
    const allowed = async (id: string, origin: CommandOrigin) =>
      (await send(id, 'switch', 'toggle', {}, origin)).ok;

    expect(await allowed('anyone', stage)).toBe(true);
    expect(await allowed('techs', stage)).toBe(false);
    expect(await allowed('techs', tech)).toBe(true);
    expect(await allowed('techs', admin)).toBe(true);
    expect(await allowed('admins', tech)).toBe(false);
    expect(await allowed('admins', admin)).toBe(true);
    // Matched by a former name, as the service lock does.
    expect(await allowed('booth', booth)).toBe(true);
    expect(await allowed('booth', stage)).toBe(false);
    expect(await allowed('booth', tech)).toBe(false);
    expect(await allowed('booth', admin)).toBe(true);
    for (const id of ['techs', 'admins', 'booth']) {
      expect(await allowed(id, automation)).toBe(true);
    }

    expect(await send('admins', 'switch', 'toggle', {}, tech)).toEqual({
      ok: false,
      error: { code: 'not_allowed', message: 'Only admins can change Walk-in music' },
    });
    expect(variables.readOnlyFor(stage.kind === 'client' ? stage.actor : undefined)).toEqual({
      [v('techs')]: 'Technicians only',
      [v('admins')]: 'Admins only',
      [v('booth')]: 'Not on this panel',
    });
    expect(variables.readOnlyFor({ kind: 'user', id: 'admin1', name: 'admin1' })).toEqual({});
  });

  it('stay under the service lock like any entity', async () => {
    setup();
    variables.create(WALK_IN);
    lock.set(true);
    expect(await send('walk_in', 'switch', 'toggle', {}, booth)).toMatchObject({
      ok: false,
      error: { code: 'locked' },
    });
    // People are never locked, and automations aren't held.
    expect((await send('walk_in', 'switch', 'toggle', {}, tech)).ok).toBe(true);
    expect((await send('walk_in', 'switch', 'toggle', {}, automation)).ok).toBe(true);
  });

  it('repair the value when the definition changes', () => {
    setup();
    for (const def of [ATTENDANCE, SERVICE, NOTE, START]) variables.create(def);
    db.variables.setValue('attendance', 400, 1, 'x');
    db.variables.setValue('service_type', 'Youth', 1, 'x');
    db.variables.setValue('note', 'Ten chars!', 1, 'x');
    db.variables.setValue('start', '2026-12-27T09:30', 1, 'x');
    variables.reload();

    expect(variables.update('attendance', { ...ATTENDANCE, max: 300 }).value).toBe(300);
    expect(store.get(v('attendance'))?.state.number).toEqual({ value: 300 });
    expect(
      variables.update('service_type', { ...SERVICE, options: ['Sunday', 'Special'] }).value,
    ).toBe('Sunday');
    expect(
      variables.update('service_type', {
        ...SERVICE,
        options: ['Sunday', 'Special'],
        initial: 'Special',
      }).value,
    ).toBe('Sunday');
    expect(variables.update('note', { ...NOTE, maxLength: 3 }).value).toBe('Ten');
    expect(variables.update('start', { ...START, hasTime: false }).value).toBe('2026-12-27');
    // A new type starts from its initial value.
    expect(variables.update('note', { ...ATTENDANCE, id: 'note', name: 'Note' }).value).toBe(0);
    expect(store.get(v('note'))?.definition.capabilities).toHaveProperty('number');

    expect(() => variables.update('attendance', { ...ATTENDANCE, min: 10, max: 5 })).toThrow(
      VariableError,
    );
    expect(() => variables.create({ ...WALK_IN, id: 'Bad id' })).toThrow(/lower case/);
    expect(() => variables.create(ATTENDANCE)).toThrow(/already/);
  });

  it('keep working by their old id after a rename', () => {
    write(
      'automations/note.yaml',
      lines(
        'alias: Note',
        'triggers: [{ trigger: state, entity: variable.walk_in }]',
        'actions: []',
      ),
    );
    setup({ automations: true });
    expect(service!.issues().issues.map((i) => i.message)).toEqual([
      expect.stringContaining('variable.walk_in'),
    ]);
    variables.create(WALK_IN);
    expect(service!.issues().issues).toEqual([]);
    variables.update('walk_in', { ...WALK_IN, id: 'walk_in_music' });
    expect(store.get(v('walk_in'))).toBeUndefined();
    expect(store.get(v('walk_in_music'))).toBeDefined();
    expect(variables.get('walk_in_music')!.formerIds).toEqual(['walk_in']);
    expect(variables.aliases()).toEqual({
      'variable.walk_in': 'variable.walk_in_music',
      'variable.walk_in_music': 'variable.walk_in_music',
    });
    expect(service!.issues().issues).toEqual([]);
    expect(service!.usesOf('enlighten', { key: 'variable.walk_in_music' })).toEqual([
      { kind: 'automation', name: 'Note' },
    ]);
    // A new variable may take the old id; then it means the new one.
    variables.create(WALK_IN);
    expect(variables.get('walk_in_music')!.formerIds).toEqual([]);
  });

  it('trigger automations and steer their conditions', async () => {
    write(
      'automations/crowd.yaml',
      lines(
        'alias: Big crowd',
        'triggers:',
        '  - trigger: state',
        '    entity: variable.attendance',
        'conditions:',
        '  - condition: template',
        '    value_template: "{{ state(\'variable.attendance\') > 50 }}"',
        '  - condition: state',
        '    entity: variable.walk_in',
        "    state: 'on'",
        '  - condition: state',
        '    entity: variable.service_type',
        '    state: [Sunday, Youth]',
        'actions:',
        '  - action: switch.set',
        '    target: { entity: mixer/amp }',
        '    data: { on: true }',
        '  - action: text.set',
        '    target: { entity: mixer/msg }',
        "    data: { value: \"{{ state('variable.service_type') }}: {{ state('variable.attendance') }}\" }",
      ),
    );
    write(
      'scripts/set_vars.yaml',
      lines(
        'alias: Set variables',
        'sequence:',
        '  - action: number.set',
        '    target: { entity: variable.attendance }',
        '    data: { value: "{{ state(\'variable.attendance\') + 10 }}" }',
        '  - action: source-select.select',
        '    target: { entity: variable.service_type }',
        '    data: { option: Youth }',
      ),
    );
    // Defined before the automation service starts, as on a restart.
    db.variables.create(VariableDefinitionSchema.parse(WALK_IN), true);
    db.variables.create(VariableDefinitionSchema.parse(ATTENDANCE), 0);
    db.variables.create(VariableDefinitionSchema.parse(SERVICE), 'Sunday');
    setup({ automations: true });
    expect(service!.issues().issues).toEqual([]);

    // Too few people: the condition stops it.
    await send('attendance', 'number', 'set', { value: 40 }, tech);
    await settle();
    expect(store.get('demo/main/mixer/amp')?.state.switch).toEqual({ on: false });

    // A script changes the variables; the automation's trigger sees it.
    await router.execute(
      { entityId: sys('script.set_vars'), capability: 'run', action: 'start', params: {} },
      tech,
    );
    await settle();
    await settle();
    expect(variables.get('attendance')).toMatchObject({ value: 50, changedBy: 'script.set_vars' });
    expect(store.get('demo/main/mixer/amp')?.state.switch).toEqual({ on: false });
    await send('attendance', 'number', 'set', { value: 51 }, tech);
    await settle();
    expect(store.get('demo/main/mixer/amp')?.state.switch).toEqual({ on: true });
    expect(store.get('demo/main/mixer/msg')?.state.text).toEqual({ value: 'Youth: 51' });
  });

  it('survive a restart, definitions and values', async () => {
    setup();
    variables.create(ATTENDANCE);
    variables.create(START);
    await send('attendance', 'number', 'set', { value: 77 }, tech);
    await send('start', 'datetime', 'set', { value: '2027-01-03T10:00' }, tech);
    variables.reorder(['start', 'attendance']);
    db.close();

    openDb();
    setup();
    expect(variables.list().map((x) => [x.id, x.value, x.changedBy])).toEqual([
      ['start', '2027-01-03T10:00', 'tech1'],
      ['attendance', 77, 'tech1'],
    ]);
    expect(store.get(v('attendance'))?.state.number).toEqual({ value: 77 });
  });

  it('travel in the config export and replace those stored on import', () => {
    setup();
    variables.create(SERVICE);
    variables.create({
      ...ATTENDANCE,
      change: 'panels',
      panels: ['Booth panel'],
      notes: 'Head count',
    });
    db.variables.setValue('attendance', 99, 5, 'Booth panel');
    variables.update('service_type', { ...SERVICE, id: 'kind' });
    const file = db.exportConfig({ includeSecrets: false });
    expect(file.variables).toEqual([
      { ...SERVICE, id: 'kind', change: 'anyone', formerIds: ['service_type'], value: 'Sunday' },
      {
        ...ATTENDANCE,
        change: 'panels',
        panels: ['Booth panel'],
        notes: 'Head count',
        value: 99,
        changedAt: 5,
        changedBy: 'Booth panel',
      },
    ]);

    variables.remove('kind');
    variables.create(WALK_IN);
    db.importConfig(JSON.parse(JSON.stringify(file)), { restoreSettings: false });
    variables.reload();
    expect(variables.list().map((x) => x.id)).toEqual(['kind', 'attendance']);
    expect(variables.get('attendance')).toMatchObject({ value: 99, changedBy: 'Booth panel' });
    expect(store.get(v('walk_in'))).toBeUndefined();
    expect(variables.aliases()['variable.service_type']).toBe('variable.kind');

    // A file from before variables keeps those stored here.
    const { variables: _dropped, ...older } = file;
    db.importConfig(older, { restoreSettings: false });
    expect(db.variables.list()).toHaveLength(2);
  });
});
