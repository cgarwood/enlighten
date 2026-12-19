import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthPrincipal } from '../auth/principal.ts';
import { silentLogger } from '../logger.ts';
import { DashboardService } from './service.ts';

let root: string;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};

const admin = { kind: 'user', user: { id: 'u1', username: 'ada', role: 'admin' } } as AuthPrincipal;
const tech = {
  kind: 'user',
  user: { id: 'u2', username: 'tom', role: 'technician' },
} as AuthPrincipal;
const panel = (name: string) =>
  ({ kind: 'panel', panel: { id: `p-${name}`, name } }) as AuthPrincipal;

function service(devices = [{ id: 'k3x9', label: 'dLive (sim)' }]) {
  return new DashboardService({
    root,
    room: () => ({ site: { id: 'demo' }, room: { id: 'main' } }),
    devices: () => devices,
    log: silentLogger,
  });
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'enlighten-dash-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('DashboardService', () => {
  it('loads dashboards with includes, templates, themes and aliases', () => {
    write('entities.yaml', 'vip1: dlive-sim/ip-1\n');
    write('themes/default.yaml', 'tokens: { surface: "#111" }\ncss: base.css\n');
    write(
      'templates/strip.yaml',
      'params: { input: { required: true } }\nwidget: { type: channel-strip, entity: "${input}" }\n',
    );
    write('shared/power.yaml', 'id: power\ntitle: Power\nwidgets: []\n');
    write(
      'main/dashboard.yaml',
      [
        'title: Main Auditorium',
        'pages:',
        '  - id: audio',
        '    title: Audio',
        '    widgets:',
        '      - use: strip',
        '        with: { input: vip1 }',
        '  - !include ../shared/power.yaml',
      ].join('\n'),
    );
    const dashboards = service();
    dashboards.reload();
    expect(dashboards.issues().issues).toEqual([]);
    const main = dashboards.get('main', admin)!;
    expect(main.pages.map((p) => p.id)).toEqual(['audio', 'power']);
    expect(main.theme.css).toEqual(['themes/base.css']);
    expect(main.entities).toEqual(['demo/main/k3x9/ip-1']);
  });

  it('reports problems with file and line, and keeps the last good version', () => {
    const good =
      'title: Main\npages:\n  - id: audio\n    title: Audio\n    widgets:\n      - type: label\n        text: Hi\n';
    write('main/dashboard.yaml', good);
    const dashboards = service();
    dashboards.reload();
    expect(dashboards.get('main', admin)?.pages[0]?.widgets).toHaveLength(1);

    write('main/dashboard.yaml', good.replace('text: Hi', 'txt: Hi'));
    dashboards.reload();
    const { issues } = dashboards.issues();
    expect(issues[0]).toMatchObject({
      severity: 'error',
      file: 'main/dashboard.yaml',
      line: 6,
      path: 'pages[0].widgets[0]',
      message: 'Unknown key "txt"',
    });
    expect(issues.at(-1)?.message).toMatch(/last version without errors/);
    expect(dashboards.get('main', admin)?.pages[0]?.widgets).toHaveLength(1);

    write('main/dashboard.yaml', 'title: [unclosed');
    dashboards.reload();
    expect(dashboards.issues().issues[0]).toMatchObject({ file: 'main/dashboard.yaml', line: 1 });
    expect(dashboards.get('main', admin)).toBeDefined();
  });

  it('points at the included file', () => {
    write('pages/bad.yaml', 'id: bad\ntitle: Bad\nwidgets:\n  - type: nope\n');
    write('main/dashboard.yaml', 'title: Main\npages:\n  - !include ../pages/bad.yaml\n');
    const dashboards = service();
    dashboards.reload();
    expect(dashboards.issues().issues[0]).toMatchObject({ file: 'pages/bad.yaml', line: 4 });
  });

  it('refuses includes outside the folder', () => {
    write('main/dashboard.yaml', 'title: Main\npages:\n  - !include ../../secret.yaml\n');
    const dashboards = service();
    dashboards.reload();
    expect(dashboards.issues().issues[0]?.message).toMatch(/outside the dashboards folder/);
  });

  it('shows a dashboard only to the panels and technicians it names', () => {
    write(
      'booth/dashboard.yaml',
      'title: Booth\naccess: { panels: [Booth left], technicians: [tom] }\npages: [{ id: a, title: A, widgets: [] }]\n',
    );
    write(
      'lobby/dashboard.yaml',
      'title: Lobby\naccess: { technicians: [] }\npages: [{ id: a, title: A, widgets: [] }]\n',
    );
    const dashboards = service();
    dashboards.reload();
    expect(dashboards.list(admin).map((d) => d.id)).toEqual(['booth', 'lobby']);
    expect(dashboards.list(tech).map((d) => d.id)).toEqual(['booth']);
    expect(dashboards.list(panel('Booth left')).map((d) => d.id)).toEqual(['booth', 'lobby']);
    expect(dashboards.list(panel('Stage')).map((d) => d.id)).toEqual(['lobby']);
    expect(dashboards.get('booth', panel('Stage'))).toBeUndefined();
  });

  it('serves theme assets but never YAML or anything outside', () => {
    write('themes/kids.css', 'body {}');
    write('themes/kids.yaml', 'tokens: {}');
    const dashboards = service();
    expect(dashboards.asset('themes/kids.css')?.type).toMatch(/text\/css/);
    expect(dashboards.asset('themes/kids.yaml')).toBeUndefined();
    expect(dashboards.asset('../outside.css')).toBeUndefined();
  });

  it('re-resolves when a device label changes', () => {
    write(
      'main/dashboard.yaml',
      'title: Main\nentities: { vip1: dlive-sim/ip-1 }\npages: [{ id: a, title: A, widgets: [] }]\n',
    );
    const devices = [{ id: 'k3x9', label: 'dLive (sim)' }];
    const dashboards = service(devices);
    dashboards.reload();
    expect(dashboards.issues().issues).toEqual([]);
    devices[0]!.label = 'dLive';
    let changed = false;
    dashboards.on('changed', () => (changed = true));
    dashboards.devicesChanged();
    expect(dashboards.issues().issues[0]?.message).toBe(
      'No device "dlive-sim" in "dlive-sim/ip-1"',
    );
    expect(changed).toBe(true);
  });
});

describe('example dashboards', () => {
  it('load against the demo devices without problems', () => {
    const labels = [
      'dLive (sim)',
      'ONYX (sim)',
      'ProPresenter Screens (sim)',
      'ProPresenter LED (sim)',
      'ATEM (sim)',
      'Videohub (sim)',
      'Wireless (sim)',
      'Music (sim)',
      'Power (sim)',
    ];
    const dashboards = new DashboardService({
      root: path.join(import.meta.dirname, '../../../../examples/dashboards'),
      room: () => ({ site: { id: 'demo' }, room: { id: 'main' } }),
      devices: () => labels.map((label, i) => ({ id: `d${i}`, label })),
      log: silentLogger,
    });
    dashboards.reload();
    expect(dashboards.issues().issues).toEqual([]);
    expect(dashboards.list(admin).map((d) => d.id)).toEqual(['kids-theater', 'main-auditorium']);
    const kids = dashboards.get('kids-theater', admin)!;
    expect(kids.theme.colorScheme).toBe('light');
    expect(kids.pages.map((p) => p.id)).toEqual(['sound', 'lights', 'power']);
  });
  it('never serves the lock PIN, and checks it', () => {
    write(
      'main/dashboard.yaml',
      [
        'title: Main',
        'access: { panels: [stage] }',
        "lock: { pin: '2468' }",
        'pages: [{ id: audio, title: Audio, widgets: [] }]',
      ].join('\n'),
    );
    const dashboards = service();
    dashboards.reload();
    const served = dashboards.get('main', panel('stage'));
    expect(served?.lock).toEqual({ pin_length: 4 });
    expect(JSON.stringify(served)).not.toContain('2468');
    expect(dashboards.checkPin('main', panel('stage'), '2468')).toBe(true);
    expect(dashboards.checkPin('main', panel('stage'), '1111')).toBe(false);
    expect(dashboards.checkPin('main', panel('stage'), '24680')).toBe(false);
    // Only for those who may see the dashboard.
    expect(dashboards.checkPin('main', panel('booth'), '2468')).toBeUndefined();
  });
});
