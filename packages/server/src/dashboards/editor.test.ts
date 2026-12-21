import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  expandIncludes,
  includePath,
  includeTarget,
  moveIncludes,
} from '@enlighten/core/dashboard';
import { silentLogger } from '../logger.ts';
import { DashboardEditor } from './editor.ts';
import { readRaw, writeRaw } from './raw.ts';
import { DashboardService } from './service.ts';

let root: string;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

function setup() {
  const dashboards = new DashboardService({
    root,
    room: () => ({ site: { id: 'demo' }, room: { id: 'main' } }),
    devices: () => [{ id: 'k3x9', label: 'dLive (sim)' }],
    log: silentLogger,
  });
  dashboards.reload();
  return { dashboards, editor: new DashboardEditor({ dashboards, log: silentLogger }) };
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'enlighten-editor-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('readRaw', () => {
  it('keeps includes as links and moves comments into notes', () => {
    const { value, migration } = readRaw(
      [
        '# The booth panel.',
        'title: Main',
        '# Fader ceiling for every strip.',
        'defaults: { channel-strip: { max: 0.9 } }',
        '# The start screen.',
        'standby:',
        '  idle: 10m',
        'pages:',
        '  # The first page.',
        '  - id: audio',
        '    title: Audio',
        '    widgets:',
        '      # Pastor only.',
        '      - type: toggle',
        '        entity: headset # the beltpack',
        '  - !include ../shared/power.yaml',
        '',
      ].join('\n'),
    );
    expect(migration).toEqual({ notes: 6, dropped: [], expanded: false });
    expect(value).toEqual({
      notes: 'The booth panel.\ndefaults — Fader ceiling for every strip.',
      title: 'Main',
      defaults: { 'channel-strip': { max: 0.9 } },
      standby: { notes: 'The start screen.', idle: '10m' },
      pages: [
        {
          notes: 'The first page.',
          id: 'audio',
          title: 'Audio',
          widgets: [
            { notes: 'Pastor only.\nentity — the beltpack', type: 'toggle', entity: 'headset' },
          ],
        },
        { $include: '../shared/power.yaml' },
      ],
    });
  });

  it('expands anchors and merge keys, and says so', () => {
    const { value, migration } = readRaw(
      'base: &b { type: button, color: red }\nother: { <<: *b, title: Hi }\n',
    );
    expect(migration.expanded).toBe(true);
    expect(value).toEqual({
      base: { type: 'button', color: 'red' },
      other: { type: 'button', color: 'red', title: 'Hi' },
    });
  });

  it('reports a syntax error with its line', () => {
    expect(() => readRaw('title: a\npages: [\n')).toThrow(/line \d/);
  });
});

describe('writeRaw', () => {
  it('writes notes first, widgets last, short values on one line, includes as tags', () => {
    const text = writeRaw('main/dashboard.yaml', {
      pages: [
        {
          widgets: [{ at: [1, 1, 2, 2], entity: 'vip1', type: 'fader', notes: 'Pastor' }],
          title: 'Audio',
          id: 'audio',
        },
        { $include: '../shared/power.yaml' },
      ],
      title: 'Main',
      notes: 'Line one\nline two',
    });
    expect(text).toBe(
      [
        'notes: |-',
        '  Line one',
        '  line two',
        'title: Main',
        '',
        'pages:',
        '  - id: audio',
        '    title: Audio',
        '    widgets:',
        '      - notes: Pastor',
        '        type: fader',
        '        entity: vip1',
        '        at: [ 1, 1, 2, 2 ]',
        '',
        '  - !include ../shared/power.yaml',
        '',
      ].join('\n'),
    );
    expect(readRaw(text).value).toEqual({
      notes: 'Line one\nline two',
      title: 'Main',
      pages: [
        {
          id: 'audio',
          title: 'Audio',
          widgets: [{ notes: 'Pastor', type: 'fader', entity: 'vip1', at: [1, 1, 2, 2] }],
        },
        { $include: '../shared/power.yaml' },
      ],
    });
  });

  it('round-trips every example file', () => {
    const examples = path.resolve(import.meta.dirname, '../../../../examples/dashboards');
    for (const file of [
      'main-auditorium/dashboard.yaml',
      'kids-theater/dashboard.yaml',
      'shared/power.yaml',
      'themes/main.yaml',
      'templates/mic-strip.yaml',
    ]) {
      const { value } = readRaw(readFileSync(path.join(examples, file), 'utf8'));
      expect(readRaw(writeRaw(file, value)).value, file).toEqual(value);
    }
  });
});

describe('include paths', () => {
  it('resolves and writes paths relative to the including file', () => {
    expect(includeTarget('main/dashboard.yaml', '../shared/power.yaml')).toBe('shared/power.yaml');
    expect(includeTarget('main/dashboard.yaml', '../../x.yaml')).toBeUndefined();
    expect(includePath('main/dashboard.yaml', 'shared/power.yaml')).toBe('../shared/power.yaml');
    expect(includePath('main/dashboard.yaml', 'main/pages/a.yaml')).toBe('pages/a.yaml');
  });

  it('rewrites includes when a value moves to another folder', () => {
    expect(
      moveIncludes(
        { widgets: [{ $include: 'strip.yaml' }] },
        'shared/page.yaml',
        'main/dashboard.yaml',
      ),
    ).toEqual({ widgets: [{ $include: '../shared/strip.yaml' }] });
  });

  it('expands includes in memory and says where each object came from', () => {
    const where = new Map<object, string>();
    const { value, issues } = expandIncludes(
      {
        'main/dashboard.yaml': { title: 'Main', pages: [{ $include: '../shared/p.yaml' }] },
        'shared/p.yaml': { id: 'p', title: 'P', widgets: [] },
      },
      'main/dashboard.yaml',
      (copy, loc) => where.set(copy, `${loc.file}#${loc.path.join('.')}`),
    );
    expect(issues).toEqual([]);
    const page = (value as { pages: object[] }).pages[0]!;
    expect(where.get(page)).toBe('shared/p.yaml#');
    expect(where.get(value as object)).toBe('main/dashboard.yaml#');
  });
});

describe('DashboardEditor', () => {
  const dashboard = 'title: Main\npages:\n  - id: audio\n    title: Audio\n    widgets: []\n';

  it('lists files with their migration and editability', () => {
    write('main/dashboard.yaml', `# Booth\n${dashboard}`);
    write('shared/hand.yaml', 'editor: false\nid: hand\ntitle: Hand\nwidgets: []\n');
    write('automations/x.yaml', 'nope: true\n');
    write('themes/logo.png', 'png');
    const { editor } = setup();
    const ws = editor.workspace();
    expect(Object.keys(ws.files).sort()).toEqual(['main/dashboard.yaml', 'shared/hand.yaml']);
    expect(ws.files['main/dashboard.yaml']).toMatchObject({
      kind: 'dashboard',
      editable: true,
      migration: { notes: 1 },
    });
    expect(ws.files['shared/hand.yaml']!.editable).toBe(false);
    expect(ws.assets).toEqual(['themes/logo.png']);
    expect(ws.dashboards).toEqual({ main: 'main/dashboard.yaml' });
  });

  it('publishes a draft, keeping the old file in history', () => {
    write('main/dashboard.yaml', dashboard);
    const { editor, dashboards } = setup();
    const base = editor.workspace().files['main/dashboard.yaml']!.hash;
    editor.saveDraft(
      'main',
      {
        'main/dashboard.yaml': {
          base,
          value: { title: 'Main room', pages: [{ id: 'audio', title: 'Audio', widgets: [] }] },
        },
      },
      'ada',
    );
    expect(read('main/dashboard.yaml')).toBe(dashboard);
    const result = editor.publish('main', 'ada');
    expect(result).toMatchObject({ ok: true, written: ['main/dashboard.yaml'] });
    expect(read('main/dashboard.yaml')).toContain('title: Main room');
    expect(dashboards.get('main', { kind: 'user', user: { role: 'admin' } } as never)?.title).toBe(
      'Main room',
    );
    expect(editor.draft('main')).toBeUndefined();

    const [entry] = editor.history();
    expect(entry).toMatchObject({
      by: 'ada',
      dashboard: 'main',
      files: { 'main/dashboard.yaml': true },
    });
    editor.restore(entry!.id, 'ada');
    expect(read('main/dashboard.yaml')).toBe(dashboard);
  });

  it('refuses a draft that adds an error, or whose file changed on disk', () => {
    write('main/dashboard.yaml', dashboard);
    const { editor } = setup();
    const base = editor.workspace().files['main/dashboard.yaml']!.hash;
    editor.saveDraft(
      'main',
      {
        'main/dashboard.yaml': {
          base,
          value: { title: 'Main', pages: [{ id: 'audio', widgets: [] }] },
        },
      },
      'ada',
    );
    const invalid = editor.publish('main', 'ada');
    expect(invalid).toMatchObject({ ok: false, reason: 'invalid' });
    expect(read('main/dashboard.yaml')).toBe(dashboard);

    editor.saveDraft(
      'main',
      {
        'main/dashboard.yaml': {
          base,
          value: { title: 'Mine', pages: [{ id: 'a', title: 'A', widgets: [] }] },
        },
      },
      'ada',
    );
    write('main/dashboard.yaml', dashboard.replace('Main', 'Theirs'));
    expect(editor.publish('main', 'ada')).toEqual({
      ok: false,
      reason: 'conflict',
      files: ['main/dashboard.yaml'],
    });
    expect(editor.publish('main', 'ada', { force: true })).toMatchObject({ ok: true });
    expect(read('main/dashboard.yaml')).toContain('title: Mine');
  });

  it('never writes a file that says editor: false', () => {
    write('main/dashboard.yaml', `editor: false\n${dashboard}`);
    const { editor } = setup();
    const base = editor.workspace().files['main/dashboard.yaml']!.hash;
    editor.saveDraft(
      'main',
      {
        'main/dashboard.yaml': {
          base,
          value: { title: 'X', pages: [{ id: 'a', title: 'A', widgets: [] }] },
        },
      },
      'ada',
    );
    expect(editor.publish('main', 'ada')).toMatchObject({ ok: false, reason: 'readonly' });
  });

  it('creates and removes dashboards', () => {
    write('main/dashboard.yaml', dashboard);
    const { editor, dashboards } = setup();
    editor.saveDraft(
      'kids',
      {
        'kids/dashboard.yaml': {
          base: null,
          value: { title: 'Kids', pages: [{ id: 'a', title: 'A', widgets: [] }] },
        },
      },
      'ada',
    );
    expect(editor.publish('kids', 'ada')).toMatchObject({ ok: true });
    expect(Object.keys(dashboards.dashboardFiles()).sort()).toEqual(['kids', 'main']);

    const base = editor.workspace().files['kids/dashboard.yaml']!.hash;
    editor.saveDraft('kids', { 'kids/dashboard.yaml': { base, value: null } }, 'ada');
    expect(editor.publish('kids', 'ada')).toMatchObject({
      ok: true,
      removed: ['kids/dashboard.yaml'],
    });
    expect(existsSync(path.join(root, 'kids'))).toBe(false);
  });

  it('only writes YAML inside the folder, outside the automation folders', () => {
    const { editor } = setup();
    for (const bad of ['../x.yaml', 'automations/a.yaml', '.drafts/x.yaml', 'main/x.css']) {
      expect(() => editor.saveDraft('main', { [bad]: { base: null, value: {} } }, 'ada')).toThrow();
    }
  });
});
