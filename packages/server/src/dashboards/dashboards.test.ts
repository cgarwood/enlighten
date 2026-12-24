import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NamedDevice } from '@enlighten/core/dashboard';
import type { AuthPrincipal } from '../auth/principal.ts';
import { EXAMPLE_VARIABLES } from '../automation/example-variables.ts';
import { AutomationService } from '../automation/service.ts';
import { ServiceLock } from '../automation/service-lock.ts';
import { SystemDevice } from '../automation/system-device.ts';
import { silentLogger } from '../logger.ts';
import { StateStore } from '../state/store.ts';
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

function service(devices: NamedDevice[] = [{ id: 'k3x9', label: 'dLive (sim)' }]) {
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
        'title: Main Room',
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
    const renamed = { id: 'p1', name: 'Stage', formerNames: ['Booth left'] };
    expect(
      dashboards.get('booth', { kind: 'panel', panel: renamed } as unknown as AuthPrincipal),
    ).toBeDefined();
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

  it('keeps references by a former name, and says which dashboards use a device', () => {
    write(
      'main/dashboard.yaml',
      'title: Main\npages: [{ id: a, title: A, widgets: [{ type: fader, entity: dlive-sim/ip-1 }] }]\n',
    );
    write('empty/dashboard.yaml', 'title: Empty\npages: [{ id: a, title: A, widgets: [] }]\n');
    const dashboards = service([
      { id: 'k3x9', label: 'Main mixer', formerNames: ['dlive-sim'] },
      { id: 'other', label: 'Lights' },
    ]);
    dashboards.reload();
    expect(dashboards.issues().issues).toEqual([]);
    expect(dashboards.usesOf('k3x9')).toEqual([{ id: 'main', title: 'Main' }]);
    expect(dashboards.usesOf('other')).toEqual([]);
  });
});

describe('help topics', () => {
  const dashboard = (help: string, pages = '[{ id: power, title: Power, widgets: [] }]') =>
    `title: Main\n${help}\npages: ${pages}\n`;

  it('splits a topic with `tabs` into its sections, and captions pictures', () => {
    write(
      'help/equipment/sound.md',
      '---\ntabs: true\nicon: audio\n---\n# Sound\n\nIn order.\n\n## Turn **on**\n\n![The *key*](key.svg)\n\n## Tips & tricks\n\nText with ![a](b.png) picture.\n',
    );
    write('help/equipment/mics.md', '---\ntabs: true\n---\n\n## On\n\nA\n\n## Off\n\nB\n');
    write('main/dashboard.yaml', dashboard(''));
    const dashboards = service();
    dashboards.reload();
    const topic = dashboards.helpTopics()['equipment/sound']!;
    expect(topic.icon).toBe('audio');
    expect(topic.tabs!.map((t) => [t.id, t.title])).toEqual([
      ['turn-on', 'Turn on'],
      ['tips-tricks', 'Tips & tricks'],
    ]);
    expect(topic.tabs![0]!.html).toContain('<p>In order.</p>');
    expect(topic.tabs![0]!.html).toMatch(
      /<figure><img [^>]*><figcaption>The <em>key<\/em><\/figcaption>/,
    );
    expect(topic.tabs![1]!.html).not.toContain('figure');
    expect(dashboards.helpTopics()['equipment/mics']!.tabs!.map((t) => t.id)).toEqual([
      'on',
      'off',
    ]);
    // Panels load guides when they need them, not with every dashboard.
    expect(dashboards.get('main', admin)!.help!.topics[0]).not.toHaveProperty('tabs');
  });

  it('loads Markdown topics with front matter and shared sections', () => {
    write('help/_sections/contact.md', '---\ntitle: ignored\n---\nCall **the booth**.\n');
    write(
      'help/front/power.md',
      [
        '---',
        'category: Using the room',
        'order: 2',
        'pages: [power]',
        '---',
        '# Power',
        '',
        'Projectors take a minute.',
        '',
        '!include ../_sections/contact.md',
        '',
        '```',
        '!include not-an-include.md',
        '```',
        'See [status](../status.md), [the site](https://example.com) and ![rack](rack.png).',
        '<script>alert(1)</script>',
      ].join('\n'),
    );
    write('help/front/start.md', '---\ntitle: Getting started\norder: 1\n---\nHello');
    write('help/status.md', '# System status\n\nGreen is good.');
    write('main/dashboard.yaml', dashboard('help: { topics: [front/*, status] }'));
    const dashboards = service();
    dashboards.reload();
    expect(dashboards.issues().issues).toEqual([]);
    const help = dashboards.get('main', admin)!.help!;
    expect(help.title).toBe('Help');
    // Topics without a category stay together, where the first of them was listed.
    expect(help.topics.map((t) => [t.id, t.title, t.category])).toEqual([
      ['front/start', 'Getting started', undefined],
      ['status', 'System status', undefined],
      ['front/power', 'Power', 'Using the room'],
    ]);
    const power = help.topics[2]!;
    expect(power.pages).toEqual(['power']);
    expect(power.html).toContain('<h1>Power</h1>');
    expect(power.html).toContain('<p>Call <strong>the booth</strong>.</p>');
    expect(power.html).not.toContain('ignored');
    expect(power.html).toContain('!include not-an-include.md');
    expect(power.html).toContain('<a href="#" data-topic="status">status</a>');
    expect(power.html).toContain('target="_blank" rel="noopener noreferrer"');
    expect(power.html).toContain('src="/api/dashboard-files/help/front/rack.png"');
    expect(power.html).not.toContain('<script>');
  });

  it('gives each dashboard its own topics, and every topic by default', () => {
    write('help/front/start.md', '# Front of house');
    write('help/backstage/start.md', '# Backstage');
    write('help/status.md', '# Status');
    write('front/dashboard.yaml', dashboard('help: { topics: [front/*, status] }'));
    write('backstage/dashboard.yaml', dashboard('help: { topics: [backstage/start, status] }'));
    write('everything/dashboard.yaml', dashboard(''));
    write('none/dashboard.yaml', dashboard('help: false'));
    const dashboards = service();
    dashboards.reload();
    const ids = (id: string) => dashboards.get(id, admin)!.help?.topics.map((t) => t.id);
    expect(ids('front')).toEqual(['front/start', 'status']);
    expect(ids('backstage')).toEqual(['backstage/start', 'status']);
    expect(ids('everything')).toHaveLength(3);
    expect(ids('none')).toBeUndefined();
  });

  it('reports broken topics without holding dashboards back', () => {
    write('help/status.md', '# Status');
    write(
      'main/dashboard.yaml',
      dashboard(
        'help: { topics: [status, nope/*] }',
        '[{ id: power, title: Power, help: missing, widgets: [{ type: button, title: Help, tap: { action: help, topic: gone } }] }]',
      ),
    );
    const dashboards = service();
    dashboards.reload();
    expect(dashboards.issues().issues.map((i) => [i.severity, i.message])).toEqual([
      ['warning', 'help: no topic matches "nope/*" (looked in help/)'],
      ['warning', 'No help topic "missing" on this dashboard'],
      ['warning', 'No help topic "gone" on this dashboard'],
    ]);

    write('help/power.md', '---\ncolour: red\n---\n# Power\n\n!include _missing.md\n');
    write('help/loop.md', '!include loop.md\n');
    dashboards.reload();
    const issues = dashboards.issues().issues.filter((i) => i.file?.startsWith('help/'));
    expect(issues).toEqual([
      expect.objectContaining({
        file: 'help/loop.md',
        line: 1,
        message: expect.stringMatching(/loop/),
      }),
      expect.objectContaining({
        file: 'help/power.md',
        line: 2,
        message: 'Front matter: Unknown key "colour"',
      }),
    ]);
    // The dashboard itself is current, not held at its last good version.
    expect(dashboards.issues().issues.some((i) => /last version/.test(i.message))).toBe(false);
    expect(dashboards.get('main', admin)!.help!.topics.map((t) => t.id)).toEqual(['status']);
  });
});

describe('example dashboards', () => {
  it('load against the demo devices without problems, with their automations', () => {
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
      'Test Pattern (sim)',
      'Kids power (sim)',
    ];
    // The rooms demo mode makes.
    const rooms = () => [
      { id: 'main-room', name: 'Main room' },
      { id: 'kids-room', name: 'Kids room' },
    ];
    const root = path.join(import.meta.dirname, '../../../../examples/dashboards');
    const room = () => ({ site: { id: 'demo' }, room: { id: 'main' } });
    const devices = () => labels.map((label, i) => ({ id: `d${i}`, label }));
    // As the server does: automations give dashboards `service-lock`, `script.x`…
    const store = new StateStore({ site: 'demo', room: 'main' });
    const system = new SystemDevice(store);
    const lock = new ServiceLock({
      device: system,
      log: silentLogger,
      load: () => undefined,
      save: () => {},
    });
    const automations = new AutomationService({
      root,
      store,
      device: system,
      lock,
      execute: async () => ({ ok: true }),
      room,
      devices,
      rooms,
      loadEnabled: () => undefined,
      saveEnabled: () => {},
      // The variables demo mode adds.
      systemAliases: () =>
        Object.fromEntries(EXAMPLE_VARIABLES.map((v) => [`variable.${v.id}`, `variable.${v.id}`])),
      log: silentLogger,
    });
    automations.reload();
    expect(automations.issues().issues).toEqual([]);
    expect(automations.list().length).toBeGreaterThan(0);
    const dashboards = new DashboardService({
      root,
      room,
      devices: () => [...devices(), { id: 'enlighten', label: 'Enlighten' }],
      aliases: () => automations.aliases(),
      rooms,
      log: silentLogger,
    });
    dashboards.reload();
    automations.stop();
    expect(dashboards.issues().issues).toEqual([]);
    expect(dashboards.list(admin).map((d) => d.id)).toEqual(['kids-room', 'main-room']);
    const kids = dashboards.get('kids-room', admin)!;
    expect(kids.theme.colorScheme).toBe('light');
    expect(kids.pages.map((p) => p.id)).toEqual(['sound', 'lights', 'power']);
    expect(kids.help?.topics.map((t) => t.id)).toEqual([
      'kids/getting-started',
      'kids/sound',
      'kids/lights',
      'kids/power',
      'shared/status',
    ]);
    const main = dashboards.get('main-room', admin)!;
    expect(main.pages.map((p) => p.id)).toContain('service');
    expect(main.help?.topics.map((t) => t.category)).toEqual([
      undefined,
      'Using the room',
      'Using the room',
      'Using the room',
      'Using the room',
      'Using the room',
      'Troubleshooting',
    ]);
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
