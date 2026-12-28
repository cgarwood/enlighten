import { describe, expect, it } from 'vitest';
import {
  breakpointFor,
  checkTemplate,
  durationMs,
  evaluateBoolean,
  evaluateTemplate,
  evaluateValue,
  expressionRefs,
  expressionRooms,
  pickBreakpoint,
  resolveDashboards,
  deviceTable,
  resolveRef,
  selectHelpTopics,
  tokenValue,
  type DashboardSources,
  type EntityView,
  type RefTable,
  type WidgetScope,
} from './index.ts';

const table: RefTable = {
  site: 'demo',
  room: 'main',
  aliases: { vip1: 'dlive-sim/ip-1', mic: 'vip1', loop: 'loop' },
  devices: { 'dlive-sim': 'k3x9', k3x9: 'k3x9' },
};

const view = (id: string, extra: Partial<EntityView> = {}): EntityView => ({
  id,
  name: id,
  online: true,
  reason: null,
  value: null,
  ...extra,
});

describe('entity references', () => {
  it('resolves aliases, device/key and full ids', () => {
    expect(resolveRef('demo/main/abc/ch1', table)).toEqual({ ok: true, id: 'demo/main/abc/ch1' });
    expect(resolveRef('dlive-sim/ip-2', table)).toEqual({ ok: true, id: 'demo/main/k3x9/ip-2' });
    expect(resolveRef('mic', table)).toEqual({ ok: true, id: 'demo/main/k3x9/ip-1' });
  });

  it('explains what is wrong', () => {
    expect(resolveRef('nope', table)).toMatchObject({ ok: false, error: 'No entity alias "nope"' });
    expect(resolveRef('atem/me1', table)).toMatchObject({
      ok: false,
      error: 'No device "atem" in "atem/me1"',
    });
    expect(resolveRef('loop', table)).toMatchObject({
      ok: false,
      error: 'Alias loop: loop → loop',
    });
  });
});

describe('device names', () => {
  it('prefer ids, then current names, then former ones', () => {
    expect(
      deviceTable([
        { id: 'a', label: 'Main mixer', formerNames: ['dlive-sim', 'lights', 'b'] },
        { id: 'b', label: 'Lights' },
      ]),
    ).toEqual({ a: 'a', b: 'b', 'main-mixer': 'a', 'dlive-sim': 'a', lights: 'b' });
  });

  it('leave out a name two devices share', () => {
    const table = deviceTable([
      { id: 'a', label: 'TV' },
      { id: 'b', label: 'tv' },
      { id: 'c', label: 'Third', formerNames: ['tv', 'old'] },
      { id: 'd', label: 'Fourth', formerNames: ['old'] },
    ]);
    expect(table).toEqual({ a: 'a', b: 'b', c: 'c', d: 'd', third: 'c', fourth: 'd' });
  });
});

describe('expressions', () => {
  const mute = view('demo/main/k3x9/ip-1', {
    value: true,
    mute: { muted: true },
    level: { value: 0.5, db: -6 },
  });
  const scope = { entity: (ref: string) => (ref === 'vip1' ? mute : null), self: mute };

  it('returns the raw value of a whole template and interpolates text', () => {
    expect(evaluateTemplate("{{ entity('vip1').mute.muted }}", scope)).toEqual({
      ok: true,
      value: true,
    });
    expect(
      evaluateTemplate(
        'Level {{ self.level.value | percent }} ({{ self.level.db | db }} dB)',
        scope,
      ),
    ).toEqual({
      ok: true,
      value: 'Level 50% (−6.0 dB)',
    });
    expect(evaluateTemplate("{{ state('missing') | default('—') }}", scope)).toEqual({
      ok: true,
      value: '—',
    });
  });

  it('reports syntax errors and finds literal references', () => {
    expect(checkTemplate('{{ a + }}')).toMatch(/in \{\{ a \+ \}\}/);
    expect(checkTemplate('{{ }}')).toBe('Empty {{ }}');
    expect(expressionRefs("{{ entity('vip1').mute.muted && state('dlive-sim/ip-2') }}")).toEqual([
      'vip1',
      'dlive-sim/ip-2',
    ]);
  });

  it('knows rooms: an entity’s, its name, and what a room holds', () => {
    const rooms = {
      ...scope,
      room: (ref: string) => (ref === 'vip1' ? { id: 'kids-room', name: 'Kids room' } : null),
      roomEntities: (room: string) => (room === 'kids-room' ? ['demo/main/k3x9/ip-1'] : []),
    };
    expect(evaluateTemplate("{{ room('vip1') }}, {{ room_name('vip1') }}", rooms)).toEqual({
      ok: true,
      value: 'kids-room, Kids room',
    });
    expect(evaluateTemplate("{{ room('missing') }}", rooms)).toEqual({ ok: true, value: null });
    expect(evaluateTemplate("{{ room_entities('kids-room') | length }}", rooms)).toEqual({
      ok: true,
      value: 1,
    });
    // Without rooms in the scope, there are none.
    expect(evaluateTemplate("{{ room_entities('kids-room') | length }}", scope)).toEqual({
      ok: true,
      value: 0,
    });
    expect(expressionRefs("{{ room('vip1') == room_name('mic') }}")).toEqual(['vip1', 'mic']);
    expect(expressionRooms("{{ room_entities('kids-room') && room('vip1') }}")).toEqual([
      'kids-room',
    ]);
  });

  // Jexl 2.3.0 refused `?` straight after a call or transform; patches/jexl@2.3.0.patch fixes it.
  it('takes a ternary straight after a function call or transform', () => {
    const cases: [string, unknown][] = [
      ["{{ state('vip1') ? 'On' : 'Off' }}", 'On'],
      ["{{ state('missing') ? 'On' : 'Off' }}", 'Off'],
      ['{{ max(1, 2) ? 1 : 0 }}', 1],
      ["{{ state('missing') | default(5) ? 'set' : 'unset' }}", 'set'],
      ["{{ self.level.value | percent ? 'shown' : 'hidden' }}", 'shown'],
      ["{{ state('vip1') ? state('missing') ? 'a' : 'b' : 'c' }}", 'b'],
      ["{{ 1 + max(1, 2) > 2 ? 'yes' : 'no' }}", 'yes'],
    ];
    for (const [template, value] of cases) {
      expect(checkTemplate(template), template).toBeUndefined();
      expect(evaluateTemplate(template, scope), template).toEqual({ ok: true, value });
    }
  });

  it('cannot call anything that is not registered', () => {
    const result = evaluateTemplate("{{ self.constructor('return 1')() }}", scope);
    expect(result.ok).toBe(false);
  });
});

describe('dynamic values', () => {
  const pack = view('demo/main/w/rx-1-pack', { value: 'muted' });
  const mute = view('demo/main/k3x9/ip-1', { value: false, mute: { muted: false } });
  const battery = view('demo/main/w/rx-1-battery', { value: 14 });
  const scope: WidgetScope = {
    entity: (ref) => ({ pack, vip1: mute })[ref] ?? null,
    self: mute,
    slots: { battery, mute },
  };

  it('picks from a state map, falling back to default', () => {
    const map = { map: { true: '$danger', default: '$surface' } };
    expect(evaluateValue(map, scope)).toBe('$surface');
    expect(evaluateValue({ entity: 'pack', map: { muted: 'red', default: 'green' } }, scope)).toBe(
      'red',
    );
    expect(
      evaluateValue({ entity: 'mute', value: 'mute.muted', map: { false: 'Live' } }, scope),
    ).toBe('Live');
  });

  it('evaluates conditions and groups', () => {
    expect(evaluateBoolean({ entity: 'battery', below: 20 }, scope)).toBe(true);
    expect(evaluateBoolean({ entity: 'pack', in: ['live', 'muted'] }, scope)).toBe(true);
    expect(
      evaluateBoolean(
        {
          match: 'any',
          conditions: [{ entity: 'vip1', state: true }, '{{ slots.battery.value < 10 }}'],
        },
        scope,
      ),
    ).toBe(false);
    expect(evaluateBoolean({ entity: 'unknown', state: 'on' }, scope)).toBe(false);
  });

  it('turns $tokens into CSS variables', () => {
    expect(tokenValue('$c-audio')).toBe('var(--c-audio)');
    expect(tokenValue('#fff')).toBe('#fff');
  });
});

describe('breakpoints', () => {
  it('borrows the nearest larger size first', () => {
    expect(breakpointFor(500)).toBe('phone');
    expect(breakpointFor(1280)).toBe('tablet');
    expect(pickBreakpoint({ tablet: 4 }, 'phone')).toBe(4);
    expect(pickBreakpoint({ phone: 1, desktop: 6 }, 'tablet')).toBe(6);
    expect(pickBreakpoint([1, 1, 2, 2], 'phone')).toEqual([1, 1, 2, 2]);
  });
});

describe('resolving dashboards', () => {
  const sources = (
    dashboard: unknown,
    extra: Partial<DashboardSources> = {},
  ): DashboardSources => ({
    dashboards: { main: { value: dashboard, file: 'main/dashboard.yaml' } },
    themes: {
      base: {
        value: {
          tokens: { surface: '#111', danger: 'red' },
          css: 'base.css',
          defaults: { fader: { meter: true } },
        },
        file: 'themes/base.yaml',
      },
      kids: {
        value: {
          extends: 'base',
          color_scheme: 'light',
          tokens: { surface: 'white' },
          css: ['kids.css'],
        },
        file: 'themes/kids.yaml',
      },
    },
    templates: {
      'mic-strip': {
        value: {
          params: { input: { required: true }, name: { default: 'Mic' } },
          widget: {
            type: 'channel-strip',
            entity: '${input}',
            title: '${name}',
            subtitle: 'Input ${input}',
          },
        },
        file: 'templates/mic-strip.yaml',
      },
    },
    entities: { value: { vip1: 'dlive-sim/ip-1' }, file: 'entities.yaml' },
    ...extra,
  });
  const context = { site: 'demo', room: 'main', devices: { 'dlive-sim': 'k3x9' } };

  it('expands templates, applies defaults in order and merges themes', () => {
    const { dashboards, issues } = resolveDashboards(
      sources({
        title: 'Main',
        theme: 'kids',
        defaults: { 'channel-strip': { max: 0.9 }, '*': { lock: 'readonly' } },
        pages: [
          {
            id: 'audio',
            title: 'Audio',
            defaults: { 'channel-strip': { max: 0.8 } },
            widgets: [
              { use: 'mic-strip', with: { input: 'vip1' }, at: [1, 1, 2, 8] },
              {
                type: 'group',
                title: 'Scenes',
                defaults: { button: { variant: 'soft' } },
                widgets: [{ type: 'button', title: 'Walk-in' }],
              },
            ],
          },
        ],
      }),
      context,
    );
    expect(issues).toEqual([]);
    const dashboard = dashboards[0]!;
    expect(dashboard.theme).toMatchObject({
      id: 'kids',
      colorScheme: 'light',
      tokens: { surface: 'white', danger: 'red' },
      css: ['themes/base.css', 'themes/kids.css'],
    });
    const [strip, group] = dashboard.pages[0]!.widgets;
    expect(strip).toMatchObject({
      type: 'channel-strip',
      entity: 'vip1',
      title: 'Mic',
      subtitle: 'Input vip1',
      max: 0.8,
      lock: 'readonly',
      at: [1, 1, 2, 8],
      id: 'audio-0',
    });
    expect(group!.widgets).toMatchObject([
      { type: 'button', variant: 'soft', lock: 'readonly', id: 'audio-1-0' },
    ]);
    expect(dashboard.entities).toEqual(['demo/main/k3x9/ip-1']);
  });

  it('reports unknown keys, types, slots, references and bad templates with their path', () => {
    const { dashboards, issues } = resolveDashboards(
      sources({
        title: 'Main',
        pages: [
          {
            id: 'audio',
            title: 'Audio',
            widgets: [
              { type: 'fader', entity: 'vip1', maxx: 1 },
              { type: 'sparkles' },
              { type: 'fader', entity: 'vip1', bind: { mute: 'vip1' } },
              { type: 'label', text: "{{ entity('nope') }}" },
              { type: 'label', text: '{{ 1 + }}' },
              { use: 'mic-strip' },
            ],
          },
        ],
      }),
      context,
    );
    expect(dashboards).toHaveLength(1);
    expect(issues.map((i) => [i.severity, i.path, i.message])).toEqual([
      ['error', 'pages[0].widgets[0]', 'Unknown key "maxx"'],
      ['error', 'pages[0].widgets[1]', expect.stringMatching(/^Unknown widget type "sparkles"/)],
      [
        'error',
        'pages[0].widgets[2].bind.mute',
        expect.stringMatching(/"fader" has no slot "mute"/),
      ],
      ['warning', 'pages[0].widgets[3].text', 'No entity alias "nope"'],
      ['error', 'pages[0].widgets[4].text', expect.stringMatching(/in \{\{ 1 \+ \}\}/)],
      ['error', 'pages[0].widgets[5]', 'Template "mic-strip" needs "input"'],
    ]);
  });

  it('takes a checklist widget, with or without Reset', () => {
    const page = (widget: Record<string, unknown>) =>
      sources({ title: 'Main', pages: [{ id: 'list', title: 'List', widgets: [widget] }] });
    const ok = resolveDashboards(
      page({ type: 'checklist', entity: 'vip1', reset: false }),
      context,
    );
    expect(ok.issues).toEqual([]);
    const bad = resolveDashboards(
      page({ type: 'checklist', entity: 'vip1', reset: 'no' }),
      context,
    );
    expect(bad.issues.map((i) => i.path)).toEqual(['pages[0].widgets[0].reset']);
  });

  it('lets a state map or condition name a slot instead of an entity', () => {
    const { issues } = resolveDashboards(
      sources({
        title: 'Main',
        pages: [
          {
            id: 'audio',
            title: 'Audio',
            widgets: [
              {
                type: 'channel-strip',
                entity: 'vip1',
                background: { entity: 'mute', map: { true: 'red' } },
                disabled: { entity: 'battery', below: 5 },
              },
            ],
          },
        ],
      }),
      context,
    );
    expect(issues).toEqual([]);
  });

  it('resolves the standby and lock screens', () => {
    const { dashboards, issues } = resolveDashboards(
      sources({
        title: 'Main',
        theme: 'base',
        pages: [{ id: 'audio', title: 'Audio', widgets: [] }],
        standby: {
          when: { entity: 'vip1', state: false },
          idle: '10m',
          defaults: { preset: { note: 'About a minute' } },
          widgets: [
            { type: 'light', entity: 'dlive-sim/house', label: 'House lights' },
            {
              type: 'preset',
              title: 'Sunday',
              steps: [
                {
                  title: 'Power',
                  do: { action: 'call', entity: 'vip1', call: 'switch.set', params: { on: true } },
                  until: { entity: 'nope', state: true },
                  timeout: '90s',
                },
              ],
            },
          ],
        },
        lock: {
          emergency: { title: 'Lights', tap: { action: 'lock' } },
        },
      }),
      context,
    );
    const main = dashboards[0]!;
    expect(main.standby?.widgets.map((w) => [w.type, w.id, w.note])).toEqual([
      ['light', 'standby-0', undefined],
      ['preset', 'standby-1', 'About a minute'],
    ]);
    expect(main.lock).toEqual({ emergency: { title: 'Lights', tap: { action: 'lock' } } });
    expect(main.entities).toContain('demo/main/k3x9/house');
    // A bad reference inside a preset's steps is found like any other.
    expect(issues.map((i) => [i.severity, i.path])).toEqual([
      ['warning', 'standby.widgets[1].steps[0].until.entity'],
    ]);
  });

  it('checks standby and lock config', () => {
    const { issues } = resolveDashboards(
      sources({
        title: 'Main',
        pages: [{ id: 'audio', title: 'Audio', widgets: [] }],
        standby: { idle: 'ten minutes', widgets: [{ type: 'preset', steps: [{}] }] },
        lock: { idle: 'soon' },
      }),
      context,
    );
    expect(issues.map((i) => i.path)).toEqual(['standby.idle', 'lock.idle']);
  });

  it('refuses a PIN: that is the panel’s', () => {
    const { dashboards, issues } = resolveDashboards(
      sources({
        title: 'Main',
        pages: [{ id: 'audio', title: 'Audio', widgets: [] }],
        lock: { pin: '1234' },
      }),
      context,
    );
    expect(dashboards).toEqual([]);
    expect(issues.map((i) => i.severity)).toEqual(['error']);
  });

  it('reads durations', () => {
    expect(durationMs(90)).toBe(90_000);
    expect(durationMs('10m')).toBe(600_000);
    expect(durationMs('1.5h')).toBe(5_400_000);
    expect(durationMs('500ms')).toBe(500);
    expect(durationMs(undefined)).toBeUndefined();
  });

  it('rejects a dashboard with no valid pages', () => {
    const { dashboards, issues } = resolveDashboards(
      sources({ title: 'Main', pages: [{ id: 'Bad Id', title: 'x', widgets: [] }] }),
      context,
    );
    expect(dashboards).toEqual([]);
    expect(issues[0]).toMatchObject({ path: 'pages[0].id', file: 'main/dashboard.yaml' });
  });
});

describe('selectHelpTopics', () => {
  const topic = (id: string, order?: number) => ({
    id,
    title: id,
    order,
    pages: [],
    html: '',
    file: `help/${id}.md`,
  });
  const catalog = [
    topic('status'),
    topic('main/power', 2),
    topic('main/start', 1),
    topic('main/deep/x'),
  ];

  it('matches ids and patterns in order, each topic once', () => {
    const ids = (patterns: string[]) => selectHelpTopics(patterns, catalog).topics.map((t) => t.id);
    expect(ids(['main/*'])).toEqual(['main/start', 'main/power']);
    expect(ids(['main/**'])).toEqual(['main/start', 'main/power', 'main/deep/x']);
    expect(ids(['status', '**'])).toEqual(['status', 'main/start', 'main/power', 'main/deep/x']);
    expect(selectHelpTopics(['main', 'status', 'kids/*'], catalog).unmatched).toEqual([0, 2]);
  });
});
