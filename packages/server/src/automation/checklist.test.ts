import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ChecklistMeta,
  ChecklistState,
  CommandOrigin,
  CommandResult,
  LocalCommand,
} from '@enlighten/core';
import { CommandRouter, type CommandTarget } from '../commands/router.ts';
import { ConfigStore } from '../db/config-store.ts';
import { silentLogger } from '../logger.ts';
import { StateStore } from '../state/store.ts';
import { AutomationService } from './service.ts';
import { ServiceLock } from './service-lock.ts';
import { SystemDevice } from './system-device.ts';

const sys = (key: string) => `demo/main/enlighten/${key}`;
const LIST = 'checklist.between';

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
    return { ok: true };
  }
}

let root: string;
let dbDir: string;
let db: ConfigStore;
let store: StateStore;
let router: CommandRouter;
let lock: ServiceLock;
let service: AutomationService | undefined;

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const lines = (...l: string[]) => `${l.join('\n')}\n`;

const panel: CommandOrigin = {
  kind: 'client',
  connectionId: 'c1',
  actor: { kind: 'panel', id: 'p1', name: 'Booth panel' },
};
const user: CommandOrigin = {
  kind: 'client',
  connectionId: 'c2',
  actor: { kind: 'user', id: 'u1', name: 'tom' },
};

const BETWEEN = lines(
  'alias: Between services',
  'sections:',
  '  - title: Stage',
  '    items:',
  '      - { id: batteries, title: Swap handheld batteries, help: main/audio }',
  '      - { id: amp, title: Amp rack on, until: "{{ state(\'mixer/amp\') }}" }',
  '  - title: Booth',
  '    items:',
  '      - { id: slides, title: Back to the first slide }',
  '      - { id: coffee, title: Refill the coffee, optional: true }',
);

/** Start the server's side: the state store, the router and the automation service. */
function setup() {
  service?.stop();
  store = new StateStore({ site: 'demo', room: 'main' }, silentLogger);
  store.setDeviceEntities('mixer', [
    { key: 'amp', name: 'Amp rack', capabilities: { switch: {} } },
  ]);
  store.setDeviceStatus('mixer', 'ok');
  store.updateState('mixer', 'amp', 'switch', { on: false });
  const device = new FakeDevice(store);
  const system = new SystemDevice(store);
  lock = new ServiceLock({
    device: system,
    log: silentLogger,
    panel: () => undefined,
    load: () => undefined,
    save: () => {},
    emergencyEntities: () => new Set() as never,
  });
  router = new CommandRouter({
    store,
    targetFor: (d) => (d === 'mixer' ? device : d === 'enlighten' ? system : undefined),
    guard: lock.check,
    timeoutMs: 60_000,
  });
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
    checklistTicks: db.checklistTicks,
    log: silentLogger,
  });
  service.start();
}

const state = (key = LIST) => store.get(sys(key))?.state.checklist as ChecklistState | undefined;
const item = (id: string) => state()!.items.find((i) => i.id === id)!;
const send = (action: string, params: Record<string, unknown> = {}, origin = panel) =>
  router.execute({ entityId: sys(LIST), capability: 'checklist', action, params }, origin);
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'enlighten-checklist-'));
  dbDir = mkdtempSync(path.join(tmpdir(), 'enlighten-checklist-db-'));
  db = new ConfigStore({
    path: path.join(dbDir, 'test.db'),
    defaultSettings: { siteName: 'Example Church', roomName: 'Main Room' },
  });
  mkdirSync(path.join(root, 'help', 'main'), { recursive: true });
  write('help/main/audio.md', '# Audio\n');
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

describe('checklists', () => {
  it('become entities with their sections, unticked', () => {
    write('checklists/between.yaml', BETWEEN);
    setup();
    const snapshot = store.get(sys(LIST))!;
    expect(snapshot.definition.name).toBe('Between services');
    const meta = snapshot.definition.capabilities.checklist as ChecklistMeta;
    expect(meta.sections.map((s) => s.title)).toEqual(['Stage', 'Booth']);
    expect(meta.sections[0]!.items).toEqual([
      { id: 'batteries', title: 'Swap handheld batteries', help: 'main/audio' },
      { id: 'amp', title: 'Amp rack on', auto: true },
    ]);
    expect(meta.sections[1]!.items[1]).toMatchObject({ optional: true });
    expect(state()).toMatchObject({ done: 0, total: 3, complete: false });
    expect(service!.issues().issues).toEqual([]);
    expect(service!.list().find((i) => i.key === LIST)?.kind).toBe('checklist');
  });

  it('keeps ticks with who and when, and takes them back', async () => {
    write('checklists/between.yaml', BETWEEN);
    setup();
    expect(await send('check', { item: 'batteries' })).toEqual({ ok: true });
    expect(item('batteries')).toEqual({
      id: 'batteries',
      done: true,
      at: new Date(2026, 11, 20, 12, 0, 0).getTime(),
      by: 'Booth panel',
    });
    // A second panel's tap keeps the first tick.
    await send('check', { item: 'batteries' }, user);
    expect(item('batteries').by).toBe('Booth panel');
    expect(state()!.done).toBe(1);

    expect(await send('uncheck', { item: 'batteries' }, user)).toEqual({ ok: true });
    expect(item('batteries')).toEqual({ id: 'batteries', done: false });
    expect(await send('check', { item: 'nope' })).toMatchObject({
      ok: false,
      error: { code: 'invalid_params' },
    });
  });

  it('is complete when every item that isn’t optional is ticked, and resets', async () => {
    write('checklists/between.yaml', BETWEEN);
    setup();
    await send('check', { item: 'batteries' });
    await send('check', { item: 'amp' });
    expect(state()!.complete).toBe(false);
    await send('check', { item: 'slides' }, user);
    expect(state()).toMatchObject({ done: 3, total: 3, complete: true });
    expect(store.get(sys(LIST))!.state.checklist).toBeDefined();

    await send('reset', {}, user);
    expect(state()).toMatchObject({ done: 0, complete: false });
    expect(state()!.items.every((i) => !i.done)).toBe(true);
  });

  it('keeps ticks across a restart, and drops items that left the file', async () => {
    write('checklists/between.yaml', BETWEEN);
    setup();
    await send('check', { item: 'batteries' });
    await send('check', { item: 'slides' }, user);

    setup();
    expect(item('batteries')).toMatchObject({ done: true, by: 'Booth panel' });
    expect(item('slides')).toMatchObject({ done: true, by: 'tom' });

    write('checklists/between.yaml', BETWEEN.replace('id: slides', 'id: first-slide'));
    service!.reload();
    expect(item('batteries').done).toBe(true);
    expect(item('first-slide').done).toBe(false);
    expect(db.checklistTicks.load('between').map((t) => t.item)).toEqual(['batteries']);
  });

  it('starts fresh when the file is renamed, but not while it has a typo', async () => {
    write('checklists/between.yaml', BETWEEN);
    setup();
    await send('check', { item: 'batteries' });

    write('checklists/between.yaml', 'alias: Between services\nsections: [');
    service!.reload();
    expect(item('batteries').done).toBe(true);
    expect(db.checklistTicks.checklists()).toEqual(['between']);

    rmSync(path.join(root, 'checklists/between.yaml'));
    write('checklists/turnaround.yaml', BETWEEN);
    service!.reload();
    expect(state()).toBeUndefined();
    expect(state('checklist.turnaround')!.done).toBe(0);
    expect(db.checklistTicks.checklists()).toEqual([]);
  });

  it('ticks an item by itself when its `until` turns true', async () => {
    write('checklists/between.yaml', BETWEEN);
    setup();
    expect(item('amp').done).toBe(false);
    store.updateState('mixer', 'amp', 'switch', { on: true });
    expect(item('amp')).toMatchObject({ done: true, automatic: true });
    expect(item('amp')).not.toHaveProperty('by');

    // Unticked by hand while still true, it stays unticked until it turns true again.
    await send('uncheck', { item: 'amp' });
    expect(item('amp').done).toBe(false);
    store.updateState('mixer', 'amp', 'switch', { on: false });
    store.updateState('mixer', 'amp', 'switch', { on: true });
    expect(item('amp').done).toBe(true);

    // A reset looks again: what is still true ticks straight away.
    await send('reset');
    expect(item('amp')).toMatchObject({ done: true, automatic: true });
    expect(item('batteries').done).toBe(false);
  });

  it('can be reset by an automation, and starts one when complete', async () => {
    write('checklists/between.yaml', BETWEEN);
    write(
      'automations/reset.yaml',
      lines(
        'triggers: { trigger: time, at: "13:00" }',
        'actions:',
        `  - { action: checklist.reset, target: { entity: ${LIST} } }`,
      ),
    );
    write(
      'automations/done.yaml',
      lines(
        `triggers: { trigger: state, entity: ${LIST}, to: true }`,
        'actions:',
        '  - { action: switch.set, target: { entity: mixer/amp }, data: { on: true } }',
      ),
    );
    setup();
    expect(service!.issues().issues).toEqual([]);
    for (const id of ['batteries', 'amp', 'slides']) await send('check', { item: id });
    await settle();
    expect((store.get('demo/main/mixer/amp')!.state.switch as { on: boolean }).on).toBe(true);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(state()!.done).toBeLessThan(3);
    expect(item('batteries').done).toBe(false);
  });

  it('records the automation that ticks an item', async () => {
    write('checklists/between.yaml', BETWEEN);
    write(
      'scripts/tick.yaml',
      lines(
        'alias: Tick slides',
        'sequence:',
        `  - { action: checklist.check, target: { entity: ${LIST} }, data: { item: slides } }`,
      ),
    );
    setup();
    await router.execute(
      { entityId: sys('script.tick'), capability: 'run', action: 'start' },
      user,
    );
    await settle();
    expect(item('slides')).toMatchObject({ done: true, by: 'Tick slides' });
  });

  it('keeps a locked panel from ticking', async () => {
    write('checklists/between.yaml', BETWEEN);
    setup();
    lock.set(true);
    expect(await send('check', { item: 'batteries' })).toMatchObject({
      ok: false,
      error: { code: 'locked' },
    });
    expect(await send('check', { item: 'batteries' }, user)).toEqual({ ok: true });
  });

  it('reports problems with their file and line', () => {
    write(
      'checklists/bad.yaml',
      lines(
        'sections:',
        '  - title: One',
        '    items:',
        '      - { id: a, title: A, help: nowhere/topic }',
        '      - { id: a, title: Again }',
        '      - { id: b, title: B, until: "{{ state(" }',
        '      - { id: Bad Id, title: C }',
      ),
    );
    write('checklists/empty.yaml', 'alias: Nothing\nsections: []\n');
    setup();
    const found = service!.issues().issues.map((i) => [i.file, i.line, i.severity, i.message]);
    expect(found).toEqual(
      expect.arrayContaining([
        ['checklists/bad.yaml', 7, 'error', expect.stringContaining('sections.0.items.3.id')],
        ['checklists/empty.yaml', 2, 'error', expect.stringContaining('sections')],
      ]),
    );
    // With the bad id fixed, the duplicate shows.
    write(
      'checklists/bad.yaml',
      lines(
        'sections:',
        '  - items:',
        '      - { id: a, title: A }',
        '      - { id: a, title: B }',
      ),
    );
    write(
      'checklists/warn.yaml',
      lines(
        'sections:',
        '  - items:',
        '      - { id: a, title: A, help: nowhere/topic }',
        '      - { id: b, title: B, until: "{{ state(\'x\') == }}" }',
      ),
    );
    service!.reload();
    const again = service!.issues().issues.map((i) => [i.file, i.line, i.severity, i.message]);
    expect(again).toEqual(
      expect.arrayContaining([
        ['checklists/bad.yaml', 4, 'error', 'Another item already has the id "a"'],
        ['checklists/warn.yaml', 4, 'error', expect.any(String)],
      ]),
    );
    write(
      'checklists/warn.yaml',
      lines('sections:', '  - items:', '      - { id: a, title: A, help: nowhere/topic }'),
    );
    service!.reload();
    expect(service!.issues().issues).toContainEqual(
      expect.objectContaining({
        file: 'checklists/warn.yaml',
        line: 3,
        severity: 'warning',
        message: 'No help topic "nowhere/topic" (looked in help/)',
      }),
    );
  });
});
