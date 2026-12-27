import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Actor,
  CommandOrigin,
  CommandResult,
  LocalCommand,
  PanelIdentity,
  RunState,
} from '@enlighten/core';
import type { NamedDevice } from '@enlighten/core/dashboard';
import { CommandRouter, type CommandTarget } from '../commands/router.ts';
import { silentLogger } from '../logger.ts';
import { StateStore } from '../state/store.ts';
import { AutomationService } from './service.ts';
import { ServiceLock } from './service-lock.ts';
import { SystemDevice } from './system-device.ts';
import { nextTime } from './triggers.ts';

const MIXER = 'demo/main/mixer';
const id = (key: string) => `${MIXER}/${key}`;
const sys = (key: string) => `demo/main/enlighten/${key}`;

/** A device that does what it is told at once, so state follows commands. */
class FakeDevice implements CommandTarget {
  sent: LocalCommand[] = [];
  failing = new Set<string>();
  readonly store: StateStore;
  constructor(store: StateStore) {
    this.store = store;
  }

  async sendCommand(command: LocalCommand): Promise<CommandResult> {
    this.sent.push(command);
    if (this.failing.has(command.entity)) {
      return { ok: false, error: { code: 'device_error', message: 'Broken' } };
    }
    const params = command.params as Record<string, unknown>;
    const set = (capability: string, state: unknown) =>
      this.store.updateState('mixer', command.entity, capability, state);
    switch (`${command.capability}.${command.action}`) {
      case 'switch.set':
        set('switch', { on: params.on });
        break;
      case 'mute.set':
        set('mute', { muted: params.muted });
        break;
      case 'level.set':
        set('level', { value: params.value });
        break;
      case 'power.set':
        // A projector that warms up: it reports on later (see `warm`).
        set('power', { state: params.state === 'on' ? 'turning-on' : params.state });
        break;
    }
    return { ok: true };
  }

  warm(key: string) {
    this.store.updateState('mixer', key, 'power', { state: 'on' });
  }
}

let root: string;
let store: StateStore;
let device: FakeDevice;
let router: CommandRouter;
let lock: ServiceLock;
let service: AutomationService;
let enabled: Record<string, boolean> | undefined;
let lockSaved: unknown;

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const lines = (...l: string[]) => `${l.join('\n')}\n`;

const panelOrigin = (name = 'Stage left'): CommandOrigin => ({
  kind: 'client',
  connectionId: 'c1',
  actor: { kind: 'panel', id: `p-${name}`, name },
});
const userOrigin: CommandOrigin = {
  kind: 'client',
  connectionId: 'c2',
  actor: { kind: 'user', id: 'u1', name: 'tom' },
};

function setup(options: { emergency?: Set<string>; rooms?: boolean } = {}) {
  store = new StateStore({ site: 'demo', room: 'main' }, silentLogger);
  if (options.rooms) {
    // The amp and house lights are in the kids' room, the rest in the main room.
    store.setLabels((deviceId, key) =>
      deviceId !== 'mixer'
        ? undefined
        : { room: ['amp', 'house', 'projector'].includes(key) ? KIDS : MAIN },
    );
  }
  store.setDeviceEntities('mixer', [
    { key: 'amp', name: 'Amp rack', capabilities: { switch: {} } },
    { key: 'vip1', name: 'VIP 1', capabilities: { mute: {}, level: {} } },
    { key: 'house', name: 'House lights', capabilities: { switch: {}, level: {} } },
    { key: 'projector', name: 'Projector', capabilities: { power: {} } },
  ]);
  store.setDeviceStatus('mixer', 'ok');
  store.updateState('mixer', 'amp', 'switch', { on: false });
  store.updateState('mixer', 'vip1', 'mute', { muted: false });
  store.updateState('mixer', 'vip1', 'level', { value: 0.5 });
  store.updateState('mixer', 'house', 'switch', { on: false });
  store.updateState('mixer', 'projector', 'power', { state: 'off' });
  store.setDeviceEntities('midi', [{ key: 'midi', name: 'MIDI', capabilities: { midi: {} } }]);
  store.setDeviceStatus('midi', 'ok');
  device = new FakeDevice(store);
  const system = new SystemDevice(store);
  lock = new ServiceLock({
    device: system,
    log: silentLogger,
    panel: (panelId) => panels.find((p) => p.id === panelId),
    load: () => lockSaved,
    save: (value) => (lockSaved = value),
    emergencyEntities: () => (options.emergency ?? new Set()) as never,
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
    devices: () => devices,
    loadEnabled: () => enabled,
    saveEnabled: (value) => (enabled = { ...value }),
    ...(options.rooms ? { rooms: () => [MAIN, KIDS] } : {}),
    log: silentLogger,
  });
  service.start();
}

const MAIN = { id: 'main-room', name: 'Main room' };
const KIDS = { id: 'kids-room', name: 'Kids room' };

const run = (key: string) => store.get(sys(key))?.state.run as RunState | undefined;
const on = (key: string) => (store.get(id(key))?.state.switch as { on: boolean }).on;
const start = (key: string, origin: CommandOrigin = userOrigin) =>
  router.execute({ entityId: sys(key), capability: 'run', action: 'start' }, origin);
/** Let promise chains (commands, run bookkeeping) settle. */
const settle = () => vi.advanceTimersByTimeAsync(0);

let devices: NamedDevice[];
let panels: PanelIdentity[];
beforeEach(() => {
  panels = [];
  devices = [
    { id: 'mixer', label: 'Mixer' },
    { id: 'midi', label: 'MIDI' },
  ];
  root = mkdtempSync(path.join(tmpdir(), 'enlighten-auto-'));
  enabled = undefined;
  lockSaved = undefined;
  write(
    'entities.yaml',
    'amp: mixer/amp\nvip1: mixer/vip1\nhouse: mixer/house\nprojector: mixer/projector\n',
  );
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  vi.setSystemTime(new Date(2026, 11, 20, 6, 0, 0)); // a Sunday, 06:00
});
afterEach(() => {
  service?.stop();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

describe('scripts', () => {
  it('run their actions in order and publish progress', async () => {
    write(
      'scripts/room_on.yaml',
      lines(
        'alias: Room on',
        'sequence:',
        '  - alias: Amplifiers',
        '    action: switch.set',
        '    target: { entity: amp }',
        '    data: { on: true }',
        '  - delay: 2s',
        '  - action: mute.set',
        '    target: { entity: [vip1] }',
        '    data: { muted: true }',
      ),
    );
    setup();
    expect(store.get(sys('script.room_on'))?.definition.name).toBe('Room on');
    expect(run('script.room_on')?.state).toBe('idle');

    await expect(start('script.room_on')).resolves.toEqual({ ok: true });
    await settle();
    expect(on('amp')).toBe(true);
    expect(run('script.room_on')).toMatchObject({
      state: 'running',
      steps: [
        { title: 'Amplifiers', status: 'done' },
        { title: 'Wait 2 s', status: 'doing' },
        { title: 'mute.set vip1', status: 'waiting' },
      ],
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.get(id('vip1'))?.state.mute).toEqual({ muted: true });
    expect(run('script.room_on')?.state).toBe('done');
  });

  it('stop at a failing action unless it says continue_on_error', async () => {
    write(
      'scripts/a.yaml',
      lines(
        'sequence:',
        '  - { action: switch.set, target: { entity: amp }, data: { on: true }, continue_on_error: true }',
        '  - { action: switch.set, target: { entity: house }, data: { on: true } }',
        '  - { action: mute.set, target: { entity: vip1 }, data: { muted: true } }',
      ),
    );
    setup();
    device.failing.add('amp');
    device.failing.add('house');
    await start('script.a');
    await settle();
    const state = run('script.a')!;
    expect(state.state).toBe('failed');
    expect(state.steps.map((s) => s.status)).toEqual(['failed', 'failed', 'waiting']);
    expect(device.sent.map((c) => c.entity)).toEqual(['amp', 'house']);
  });

  it('wait for a template, going on or stopping when it times out', async () => {
    write(
      'scripts/projector.yaml',
      lines(
        'sequence:',
        '  - { action: power.set, target: { entity: projector }, data: { state: "on" } }',
        "  - wait_template: \"{{ state('projector') == 'on' }}\"",
        '    timeout: 90s',
        '  - { action: switch.set, target: { entity: house }, data: { on: true } }',
      ),
    );
    write(
      'scripts/strict.yaml',
      lines(
        'sequence:',
        "  - wait_template: \"{{ state('projector') == 'standby' }}\"",
        '    timeout: 5s',
        '    continue_on_timeout: false',
        '  - { action: switch.set, target: { entity: amp }, data: { on: true } }',
      ),
    );
    setup();
    await start('script.projector');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(on('house')).toBe(false);
    device.warm('projector');
    await settle();
    expect(on('house')).toBe(true);
    expect(run('script.projector')?.state).toBe('done');

    await start('script.strict');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run('script.strict')).toMatchObject({ state: 'failed', message: 'Timed out waiting' });
    expect(on('amp')).toBe(false);
  });

  it('branch and loop', async () => {
    write(
      'scripts/b.yaml',
      lines(
        'sequence:',
        '  - if: { condition: state, entity: amp, state: "off" }',
        '    then: { action: switch.set, target: { entity: amp }, data: { on: true } }',
        '  - choose:',
        '      - conditions: "{{ state(\'house\') }}"',
        '        sequence: { action: level.set, target: { entity: vip1 }, data: { value: 0.1 } }',
        '    default: { action: level.set, target: { entity: vip1 }, data: { value: 0.9 } }',
        '  - repeat:',
        '      count: 3',
        '      sequence: { action: mute.set, target: { entity: vip1 }, data: { muted: true } }',
        '  - condition: state',
        '    entity: amp',
        '    state: "off"',
        '  - { action: switch.set, target: { entity: house }, data: { on: true } }',
      ),
    );
    setup();
    await start('script.b');
    await settle();
    expect(on('amp')).toBe(true);
    expect(store.get(id('vip1'))?.state.level).toEqual({ value: 0.9 });
    expect(device.sent.filter((c) => c.capability === 'mute')).toHaveLength(3);
    // The inline condition was false: the run stops quietly.
    expect(on('house')).toBe(false);
    expect(run('script.b')).toMatchObject({ state: 'done', message: 'A condition was not met' });
  });

  it('follow their run mode', async () => {
    const body = lines(
      'sequence:',
      '  - delay: 10s',
      '  - { action: switch.set, target: { entity: amp }, data: { on: true } }',
    );
    write('scripts/single.yaml', body);
    write('scripts/queued.yaml', `mode: queued\n${body}`);
    write('scripts/restart.yaml', `mode: restart\n${body}`);
    setup();

    await start('script.single');
    expect(await start('script.single')).toMatchObject({ ok: false, error: { code: 'busy' } });

    await start('script.queued');
    await start('script.queued');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run('script.queued')?.state).toBe('running');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run('script.queued')?.state).toBe('done');

    device.sent = [];
    await start('script.restart');
    await vi.advanceTimersByTimeAsync(5_000);
    await start('script.restart');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(device.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(device.sent).toHaveLength(1);
  });

  it('can be stopped mid-run', async () => {
    write(
      'scripts/s.yaml',
      lines(
        'sequence:',
        '  - delay: 1m',
        '  - { action: switch.set, target: { entity: amp }, data: { on: true } }',
      ),
    );
    setup();
    await start('script.s');
    await router.execute(
      { entityId: sys('script.s'), capability: 'run', action: 'stop' },
      userOrigin,
    );
    await settle();
    expect(run('script.s')?.state).toBe('cancelled');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(on('amp')).toBe(false);
  });
});

describe('automations', () => {
  it('run when a state trigger fires and their conditions hold', async () => {
    write(
      'automations/lights.yaml',
      lines(
        'triggers:',
        '  - trigger: state',
        '    entity: amp',
        '    from: "off"',
        '    to: "on"',
        'conditions:',
        '  - condition: state',
        '    entity: vip1',
        '    value: mute.muted',
        '    state: false',
        'actions:',
        '  - { action: switch.set, target: { entity: house }, data: { on: true } }',
      ),
    );
    setup();
    store.updateState('mixer', 'vip1', 'mute', { muted: true });
    store.updateState('mixer', 'amp', 'switch', { on: true });
    await settle();
    expect(on('house')).toBe(false); // condition failed
    expect(run('automation.lights')?.skipped).toMatchObject({
      trigger: 'Amp rack changed to on',
      why: 'VIP 1 is on, not off',
    });

    store.updateState('mixer', 'amp', 'switch', { on: false });
    store.updateState('mixer', 'vip1', 'mute', { muted: false });
    store.updateState('mixer', 'amp', 'switch', { on: true });
    await settle();
    expect(on('house')).toBe(true);
    expect(store.get(sys('automation.lights'))?.state.switch).toEqual({ on: true });
    // It ran since, so nothing was skipped any more.
    expect(run('automation.lights')).toMatchObject({ reason: 'Amp rack changed to on' });
    expect(run('automation.lights')?.skipped).toBeUndefined();
  });

  it('say which condition failed, and report bursts once a second', async () => {
    write(
      'automations/lights.yaml',
      lines(
        'triggers: { trigger: state, entity: vip1, value: level.value }',
        'conditions:',
        '  condition: or',
        '  conditions:',
        "    - { condition: time, after: '09:00', before: '12:00' }",
        '    - { condition: numeric_state, entity: vip1, value: level.value, above: 0.9 }',
        'actions: []',
      ),
    );
    setup();
    let published = 0;
    store.subscribe((event) => {
      if (event.type === 'state' && event.entityId === sys('automation.lights')) published++;
    });
    for (const value of [0.1, 0.2, 0.3]) {
      store.updateState('mixer', 'vip1', 'level', { value });
      await settle();
    }
    expect(published).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(published).toBe(2);
    expect(run('automation.lights')?.skipped?.why).toBe(
      "it wasn't after 09:00 before 12:00, and VIP 1 is 0.3, not above 0.9",
    );
  });

  it('say which step failed, and why', async () => {
    write(
      'scripts/off.yaml',
      lines(
        'sequence:',
        '  - alias: Projector off',
        '    action: power.set',
        '    target: { entity: projector }',
        "    data: { state: 'off' }",
        '    continue_on_error: true',
        '  - { action: switch.set, target: { entity: amp }, data: { on: false } }',
      ),
    );
    setup();
    device.failing.add('projector');
    await start('script.off');
    await settle();
    const state = run('script.off')!;
    expect(state.message).toMatch(/^Projector off: .*Broken/);
    expect(state.reason).toMatch(/^Started by /);
    expect(state.steps[0]).toMatchObject({ status: 'failed' });
    expect(state.steps[0]?.message).toContain('Broken');
    expect(state.steps[1]).toMatchObject({ status: 'done' });
  });

  it("don't fire for an entity's first value, and wait out `for`", async () => {
    write(
      'automations/held.yaml',
      lines(
        'triggers: { trigger: state, entity: mixer/late, to: true, for: 30s }',
        'actions: { action: switch.set, target: { entity: house }, data: { on: true } }',
      ),
    );
    setup();
    store.setDeviceEntities('mixer', [
      ...store
        .snapshot('*')
        .filter((s) => s.definition.deviceId === 'mixer')
        .map((s) => ({
          key: s.definition.id.split('/').pop()!,
          name: s.definition.name,
          capabilities: s.definition.capabilities,
        })),
      { key: 'late', name: 'Late', capabilities: { switch: {} } },
    ]);
    store.updateState('mixer', 'late', 'switch', { on: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(on('house')).toBe(false);

    store.updateState('mixer', 'late', 'switch', { on: false });
    store.updateState('mixer', 'late', 'switch', { on: true });
    await vi.advanceTimersByTimeAsync(20_000);
    store.updateState('mixer', 'late', 'switch', { on: false });
    store.updateState('mixer', 'late', 'switch', { on: true });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(on('house')).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(on('house')).toBe(true);
  });

  it('run on a schedule, on chosen weekdays', async () => {
    write(
      'automations/lock.yaml',
      lines(
        'triggers: { trigger: time, at: "09:55", weekday: sun }',
        'actions: { action: switch.set, target: { entity: service-lock }, data: { on: true } }',
      ),
    );
    setup();
    await vi.advanceTimersByTimeAsync(3 * 3600_000 + 54 * 60_000);
    expect(lock.isOn).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lock.isOn).toBe(true);
  });

  it('can be turned off, and remember it', async () => {
    write(
      'automations/x.yaml',
      lines(
        'triggers: { trigger: state, entity: amp }',
        'actions: { action: switch.set, target: { entity: house }, data: { on: true } }',
      ),
    );
    setup();
    await router.execute(
      { entityId: sys('automation.x'), capability: 'switch', action: 'set', params: { on: false } },
      userOrigin,
    );
    expect(enabled).toEqual({ 'automation.x': false });
    store.updateState('mixer', 'amp', 'switch', { on: true });
    await settle();
    expect(on('house')).toBe(false);

    service.stop();
    setup();
    expect(store.get(sys('automation.x'))?.state.switch).toEqual({ on: false });
  });

  it('fire on startup and when a device connects', async () => {
    write(
      'automations/boot.yaml',
      lines(
        'triggers:',
        '  - trigger: startup',
        '  - { trigger: device, device: mixer, to: connected }',
        'mode: queued',
        'actions: { action: level.set, target: { entity: vip1 }, data: { value: 0.25 } }',
      ),
    );
    setup();
    await settle();
    expect(device.sent).toHaveLength(1);
    store.setDeviceStatus('mixer', 'disconnected');
    store.setDeviceStatus('mixer', 'ok');
    await settle();
    expect(device.sent).toHaveLength(2);
  });
});

describe('the device trigger', () => {
  it('tells a problem from a device that is only off', async () => {
    write(
      'automations/alert.yaml',
      lines(
        'triggers: { trigger: device, device: mixer, to: problem }',
        'mode: queued',
        'actions: { action: switch.set, target: { entity: service-lock }, data: { on: true } }',
      ),
    );
    setup();
    let condition: 'off' | 'problem' = 'off';
    store.setJudge((_id, status) => ({ condition: status === 'ok' ? 'online' : condition }));
    store.setDeviceStatus('mixer', 'disconnected');
    await settle();
    expect(lock.isOn).toBe(false);
    condition = 'problem';
    store.refreshDevice('mixer');
    await settle();
    expect(lock.isOn).toBe(true);
  });
});

describe('event triggers', () => {
  const cc = (controller: number, value: number, previous?: number) =>
    store.publishEvent('midi', 'midi', 'midi', {
      type: 'controlChange',
      channel: 1,
      controller,
      value,
      ...(previous === undefined ? {} : { previous }),
    });
  const level = () => (store.get(id('vip1'))?.state.level as { value: number }).value;

  it('tell the device what to watch for, and act on what fired them', async () => {
    write(
      'automations/fader.yaml',
      lines(
        'triggers:',
        '  - trigger: midi',
        '    entity: midi/midi',
        '    type: controlChange',
        '    channel: 1',
        '    controller: 7',
        'conditions: "{{ trigger.value > 0 }}"',
        'actions:',
        '  - action: level.set',
        '    target: { entity: vip1 }',
        '    data: { value: "{{ trigger.value / 127 }}" }',
      ),
    );
    setup();
    await settle();
    expect(service.issues().issues).toEqual([]);
    expect(store.subscriptions('midi')).toEqual([
      {
        key: 'midi',
        capability: 'midi',
        filters: [{ type: 'controlChange', channel: 1, controller: 7 }],
      },
    ]);

    cc(7, 127);
    await settle();
    expect(level()).toBe(1);
    cc(8, 0); // another controller
    cc(7, 0); // the condition doesn't hold
    await settle();
    expect(level()).toBe(1);

    // Turned off, it stops watching.
    await router.execute(
      {
        entityId: sys('automation.fader'),
        capability: 'switch',
        action: 'set',
        params: { on: false },
      },
      userOrigin,
    );
    await settle();
    expect(store.subscriptions('midi')).toEqual([]);
  });

  it('fire once when a value enters a range', async () => {
    write(
      'automations/pedal.yaml',
      lines(
        'triggers:',
        '  - { trigger: midi, entity: midi/midi, controller: 64, above: 63 }',
        'actions:',
        '  - { action: switch.set, target: { entity: amp }, data: { on: "{{ !state(\'amp\') }}" } }',
      ),
    );
    setup();
    await settle();
    cc(64, 127, 0);
    await settle();
    expect(on('amp')).toBe(true);
    cc(64, 100, 127); // still above: no change
    await settle();
    expect(on('amp')).toBe(true);
  });

  it('reject filters the capability does not have', () => {
    write(
      'automations/bad.yaml',
      lines('triggers:', '  - { trigger: dmx, entity: midi/midi }', 'actions: []'),
    );
    setup();
    expect(
      service
        .issues()
        .issues.map((i) => i.message)
        .join('\n'),
    ).toMatch(/channel/);
  });
});

describe('scenes', () => {
  it('bring entities to their states, from a panel or a script', async () => {
    write(
      'scenes/service.yaml',
      lines(
        'name: Service defaults',
        'entities:',
        '  vip1: { mute: false, level: 0.75 }',
        '  house: { switch: on }',
      ),
    );
    write('scripts/reset.yaml', 'sequence: [{ scene: scene.service }]\n');
    setup();
    store.updateState('mixer', 'vip1', 'mute', { muted: true });
    await router.execute(
      { entityId: sys('scene.service'), capability: 'trigger', action: 'fire' },
      userOrigin,
    );
    expect(store.get(id('vip1'))?.state).toEqual({
      mute: { muted: false },
      level: { value: 0.75 },
    });
    expect(on('house')).toBe(true);

    device.sent = [];
    await start('script.reset');
    await settle();
    expect(device.sent).toHaveLength(3);
  });
});

describe('config problems', () => {
  it('are reported with lines, and a broken item keeps its last good version', async () => {
    write(
      'scripts/a.yaml',
      'sequence: [{ action: switch.set, target: { entity: amp }, data: { on: true } }]\n',
    );
    setup();
    expect(service.issues().issues).toEqual([]);

    write(
      'scripts/a.yaml',
      lines(
        'sequence:',
        '  - action: switch.set',
        '    target: { entity: amp }',
        '    data: { onn: true }',
      ),
    );
    write(
      'scripts/b.yaml',
      lines('sequence:', '  - action: mute.explode', '    target: { entity: nobody }'),
    );
    write('automations/c.yaml', lines('triggers: []', 'actions:', '  - frobnicate: 1'));
    service.reload();
    const { issues } = service.issues();
    expect(issues).toContainEqual(
      expect.objectContaining({ severity: 'error', file: 'scripts/a.yaml', line: 4 }),
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        file: 'scripts/b.yaml',
        line: 2,
        message: 'mute has no action "explode"',
      }),
    );
    expect(issues).toContainEqual(expect.objectContaining({ file: 'automations/c.yaml', line: 3 }));
    expect(issues).toContainEqual(
      expect.objectContaining({
        severity: 'warning',
        message: expect.stringContaining('script.a keeps'),
      }),
    );
    // script.a still works as it was.
    await start('script.a');
    await settle();
    expect(on('amp')).toBe(true);
  });

  it('warn about entities that do not resolve', () => {
    write(
      'scripts/a.yaml',
      lines(
        'sequence:',
        '  - action: switch.set',
        '    target: { entity: nobody }',
        '    data: { on: true }',
      ),
    );
    setup();
    expect(service.issues().issues).toEqual([
      expect.objectContaining({
        severity: 'warning',
        message: 'No entity alias "nobody"',
        line: 3,
      }),
    ]);
  });
});

describe('rooms', () => {
  it('target every entity in a room with the capability', async () => {
    write(
      'scripts/kids_on.yaml',
      lines(
        'room: kids-room',
        'sequence:',
        '  - action: switch.set',
        '    target: { room: kids-room }',
        '    data: { on: true }',
        '  - action: mute.set',
        '    target: { room: [main-room], entity: vip1 }',
        '    data: { muted: true }',
      ),
    );
    setup({ rooms: true });
    expect(service.issues().issues).toEqual([]);
    await start('script.kids_on');
    await settle();
    expect(on('amp')).toBe(true);
    expect(on('house')).toBe(true);
    // The projector has no switch; the entity named and the room together reach vip1 once.
    expect(device.sent.map((c) => `${c.entity} ${c.capability}`)).toEqual([
      'amp switch',
      'house switch',
      'vip1 mute',
    ]);
    expect(service.rooms().get('script.kids_on')).toBe('kids-room');
  });

  it('give templates an entity’s room and a room’s entities', async () => {
    write(
      'scripts/a.yaml',
      lines(
        'sequence:',
        "  - wait_template: \"{{ room('amp') == 'kids-room' && room_name('vip1') == 'Main room' }}\"",
        '    timeout: 1',
        '  - action: switch.set',
        '    target: { entity: amp }',
        '    data: { on: true }',
        '  - wait_template: "{{ room_entities(\'kids-room\')|length == 3 }}"',
        '    timeout: 1',
        '  - action: switch.set',
        '    target: { entity: house }',
        '    data: { on: true }',
      ),
    );
    setup({ rooms: true });
    expect(service.issues().issues).toEqual([]);
    await start('script.a');
    await settle();
    expect(on('amp')).toBe(true);
    expect(on('house')).toBe(true);
  });

  it('warn about rooms that don’t exist, with the line', () => {
    write(
      'scripts/a.yaml',
      lines(
        'room: kids',
        'sequence:',
        '  - action: switch.set',
        '    target: { room: chapel }',
        '    data: { on: true }',
        '  - wait_template: "{{ room_entities(\'loft\') }}"',
      ),
    );
    setup({ rooms: true });
    const issues = service.issues().issues;
    expect(issues.map((i) => [i.line, i.message])).toEqual([
      [1, 'No room "kids" (rooms: main-room, kids-room)'],
      [4, 'No room "chapel" (rooms: main-room, kids-room)'],
      [6, 'No room "loft" (rooms: main-room, kids-room)'],
    ]);
    expect(issues.every((i) => i.severity === 'warning' && i.file === 'scripts/a.yaml')).toBe(true);
  });

  it('fail a step whose room is unknown when it runs', async () => {
    write(
      'scripts/a.yaml',
      lines(
        'sequence:',
        '  - action: switch.set',
        '    target: { room: chapel }',
        '    data: { on: true }',
      ),
    );
    setup();
    expect(service.issues().issues).toEqual([
      expect.objectContaining({
        message: 'No room "chapel": this server has no rooms yet (Admin › Rooms)',
      }),
    ]);
    await start('script.a');
    await settle();
    expect(run('script.a')).toMatchObject({
      state: 'failed',
      message: 'switch.set: no room "chapel"',
    });
  });
});

describe('service lock', () => {
  const mute = (origin: CommandOrigin) =>
    router.execute(
      { entityId: id('vip1'), capability: 'mute', action: 'set', params: { muted: true } },
      origin,
    );
  const panel = (name: string): Actor => ({ kind: 'panel', id: `p-${name}`, name });

  it('refuses locked panels but never people', async () => {
    setup();
    await router.execute(
      { entityId: sys('service-lock'), capability: 'switch', action: 'set', params: { on: true } },
      userOrigin,
    );
    expect(lockSaved).toMatchObject({ on: true });
    expect(await mute(panelOrigin())).toMatchObject({ ok: false, error: { code: 'locked' } });
    expect(await mute(userOrigin)).toEqual({ ok: true });
    // Automations are never locked either.
    expect(await mute({ kind: 'automation', automationId: 'script.x' })).toEqual({ ok: true });
    expect(lock.stateFor(panel('Stage left'))).toMatchObject({ locked: true });
  });

  it('applies to chosen panels and allows chosen entities', async () => {
    write('service-lock.yaml', 'panels: [Stage left]\nallow: [house]\n');
    setup({ emergency: new Set([id('amp')]) });
    lock.set(true);
    expect(await mute(panelOrigin('Booth'))).toEqual({ ok: true });
    expect(await mute(panelOrigin('Stage left'))).toMatchObject({ ok: false });
    const set = (key: string) =>
      router.execute(
        { entityId: id(key), capability: 'switch', action: 'set', params: { on: true } },
        panelOrigin('Stage left'),
      );
    expect(await set('house')).toEqual({ ok: true });
    expect(await set('amp')).toEqual({ ok: true }); // the emergency button's entity
  });

  it('holds panels by their home room', async () => {
    write('service-lock.yaml', 'rooms: [main-room]\n');
    setup({ rooms: true });
    expect(service.issues().issues).toEqual([]);
    panels = [
      { id: 'p-Stage left', name: 'Stage left', room: 'main-room' },
      { id: 'p-Kids door', name: 'Kids door', room: 'kids-room' },
      { id: 'p-Lobby', name: 'Lobby' },
    ];
    lock.set(true);
    expect(await mute(panelOrigin('Stage left'))).toMatchObject({ ok: false });
    // A room's panels may still work another room's equipment.
    expect(await mute(panelOrigin('Kids door'))).toEqual({ ok: true });
    expect(await mute(panelOrigin('Lobby'))).toEqual({ ok: true });
    expect(lock.holdsRoom('main-room', panels)).toBe(true);
    expect(lock.holdsRoom('kids-room', panels)).toBe(false);
  });

  it('still holds a panel that was renamed, also while it is connected', async () => {
    write('service-lock.yaml', 'panels: [Stage left]\n');
    setup();
    lock.set(true);
    const renamed = { id: 'p-Stage left', name: 'Side stage' };
    panels = [{ ...renamed, formerNames: ['Stage left'] }];
    expect(await mute(panelOrigin('Stage left'))).toMatchObject({ ok: false });
    // The file now has the new name, but the panel connected under the old one.
    write('service-lock.yaml', 'panels: [Side stage]\n');
    service.reload();
    expect(await mute(panelOrigin('Stage left'))).toMatchObject({ ok: false });
    // Another panel took the name: this one is no longer meant.
    write('service-lock.yaml', 'panels: [Stage left]\n');
    service.reload();
    panels = [renamed];
    expect(await mute(panelOrigin('Stage left'))).toEqual({ ok: true });
  });

  it('lets a panel off with the PIN until the lock next turns off', async () => {
    setup();
    lock.set(true);
    lock.exempt('p-Stage left');
    expect(await mute(panelOrigin())).toEqual({ ok: true });
    lock.set(false);
    lock.set(true);
    expect(await mute(panelOrigin())).toMatchObject({ ok: false });
  });

  it('stays on across a restart', () => {
    setup();
    lock.set(true);
    service.stop();
    setup();
    expect(lock.isOn).toBe(true);
    expect(store.get(sys('service-lock'))?.state.switch).toEqual({ on: true });
  });
});

describe('devices', () => {
  it('keep their former names, and know what uses them', async () => {
    write(
      'scripts/quiet.yaml',
      lines(
        'alias: Quiet',
        'sequence:',
        '  - action: mute.set',
        '    target: { entity: mixer/vip1 }',
        '    data: { muted: true }',
      ),
    );
    write(
      'automations/lost.yaml',
      lines(
        'alias: Lost mixer',
        'triggers: [{ trigger: device, device: midi, to: disconnected }]',
        'conditions: ["{{ entity(\'mixer/amp\').value }}"]',
        'actions: []',
      ),
    );
    write('service-lock.yaml', 'allow: [vip1]\n');
    setup();
    expect(service.issues().issues).toEqual([]);
    expect(service.usesOf('mixer')).toEqual([
      { kind: 'automation', name: 'Lost mixer' },
      { kind: 'script', name: 'Quiet' },
      { kind: 'service-lock', name: 'Service lock' },
    ]);
    expect(service.usesOf('midi')).toEqual([{ kind: 'automation', name: 'Lost mixer' }]);

    devices[0] = { id: 'mixer', label: 'Main desk', formerNames: ['mixer'] };
    service.devicesChanged();
    await start('script.quiet');
    await settle();
    expect(device.sent.at(-1)).toMatchObject({ entity: 'vip1', capability: 'mute' });
  });
});

describe('nextTime', () => {
  it('finds the next allowed day and time', () => {
    const sunday6am = new Date(2026, 11, 20, 6, 0, 0);
    expect(nextTime(sunday6am, ['07:00']).getHours()).toBe(7);
    expect(nextTime(sunday6am, ['05:00']).getDate()).toBe(21);
    expect(nextTime(sunday6am, ['05:00'], 'sun').getDate()).toBe(27);
    expect(nextTime(sunday6am, ['09:00', '07:30:15'], ['sun'])).toEqual(
      new Date(2026, 11, 20, 7, 30, 15),
    );
  });
});

describe('manual steps', () => {
  const statuses = (key: string) => run(key)!.steps.map((s) => s.status);
  const confirm = (key: string, step: number, origin = panelOrigin(), startedAt?: number) =>
    router.execute(
      {
        entityId: sys(key),
        capability: 'run',
        action: 'confirm',
        params: { step, startedAt: startedAt ?? run(key)!.startedAt! },
      },
      origin,
    );
  const script = (...steps: string[]) =>
    write('scripts/s.yaml', lines('sequence:', ...steps.map((s) => `  ${s}`)));
  const AMP_ON = 'action: switch.set, target: { entity: mixer/amp }, data: { on: true }';
  const HOUSE_ON = 'action: switch.set, target: { entity: mixer/house }, data: { on: true }';

  it('holds the steps after it until someone ticks it off', async () => {
    script('- { manual: Turn on the desk, help: main/desk#turn-on }', `- { ${AMP_ON} }`);
    setup();
    expect(run('script.s')!.steps[0]).toEqual({
      title: 'Turn on the desk',
      status: 'waiting',
      manual: true,
      help: 'main/desk#turn-on',
    });
    await start('script.s');
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(statuses('script.s')).toEqual(['todo', 'waiting']);
    expect(on('amp')).toBe(false);

    expect(await confirm('script.s', 0)).toEqual({ ok: true });
    await settle();
    expect(on('amp')).toBe(true);
    expect(run('script.s')).toMatchObject({ state: 'done', steps: [{ by: 'Stage left' }, {}] });
    // A second panel's tap is no problem.
    expect(await confirm('script.s', 0)).toEqual({ ok: true });
  });

  it('ticks itself off when `until` holds', async () => {
    script(
      `- { manual: Switch on the amp, until: "{{ state('mixer/amp') }}" }`,
      `- { ${HOUSE_ON} }`,
    );
    setup();
    await start('script.s');
    await settle();
    expect(run('script.s')!.steps[0]).toMatchObject({ status: 'todo', auto: true });
    store.updateState('mixer', 'amp', 'switch', { on: true });
    await settle();
    expect(run('script.s')!.state).toBe('done');
    expect(run('script.s')!.steps[0]).not.toHaveProperty('by');
    expect(on('house')).toBe(true);
  });

  it('runs steps with `after` beside the others, once what they name is done', async () => {
    script(
      '- { id: desk, manual: Turn on the desk, after: [] }',
      `- { ${AMP_ON}, after: desk }`,
      `- { ${HOUSE_ON} }`,
    );
    setup();
    expect(run('script.s')!.steps.map((s) => s.after)).toEqual([[], [0], undefined]);
    await start('script.s');
    await settle();
    expect(statuses('script.s')).toEqual(['todo', 'waiting', 'done']);
    expect([on('amp'), run('script.s')!.state]).toEqual([false, 'running']);
    await confirm('script.s', 0);
    await settle();
    expect([on('amp'), run('script.s')!.state]).toEqual([true, 'done']);
  });

  it('ends without an optional step, which can still be ticked off', async () => {
    script('- { manual: Check the batteries, optional: true }', `- { ${AMP_ON} }`);
    setup();
    await start('script.s');
    await settle();
    expect(run('script.s')!.state).toBe('done');
    expect(statuses('script.s')).toEqual(['todo', 'done']);
    await confirm('script.s', 0);
    expect(run('script.s')).toMatchObject({ state: 'done', steps: [{ status: 'done' }, {}] });
  });

  it('leaves an optional step open that waits for the last step', async () => {
    script(`- { id: amp, ${AMP_ON} }`, '- { manual: Listen, optional: true, after: amp }');
    setup();
    await start('script.s');
    await settle();
    expect(run('script.s')!.state).toBe('done');
    expect(statuses('script.s')).toEqual(['done', 'todo']);
  });

  it('closes open steps when the run fails or is stopped', async () => {
    script('- { manual: Turn on the desk, after: [] }', '- delay: 1s', `- { ${AMP_ON} }`);
    setup();
    device.failing.add('amp');
    await start('script.s');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(run('script.s')!.state).toBe('failed');
    expect(statuses('script.s')).toEqual(['waiting', 'done', 'failed']);
    expect(await confirm('script.s', 0)).toMatchObject({ ok: false });

    await vi.advanceTimersByTimeAsync(1);
    await start('script.s');
    await settle();
    await router.execute(
      { entityId: sys('script.s'), capability: 'run', action: 'stop' },
      userOrigin,
    );
    await settle();
    expect(run('script.s')!.state).toBe('cancelled');
    expect(statuses('script.s')[0]).toBe('waiting');
    expect(on('amp')).toBe(false);
  });

  it('refuses a tick meant for an earlier run, or for a step nobody has to do', async () => {
    script('- { manual: Turn on the desk }', `- { ${AMP_ON} }`);
    setup();
    await start('script.s');
    const startedAt = run('script.s')!.startedAt!;
    expect(await confirm('script.s', 0, panelOrigin(), startedAt - 5)).toMatchObject({ ok: false });
    expect(await confirm('script.s', 1)).toMatchObject({ ok: false });
    expect(on('amp')).toBe(false);
  });

  it('keeps a locked panel from ticking steps off', async () => {
    script('- { manual: Turn on the desk }');
    setup();
    await start('script.s');
    lock.set(true);
    expect(await confirm('script.s', 0)).toMatchObject({ ok: false, error: { code: 'locked' } });
  });

  it('reports ids, `after` and manual steps that can’t work', () => {
    write(
      'scripts/a.yaml',
      lines('sequence:', '  - { manual: One, after: two }', '  - { id: two, manual: Two }'),
    );
    write('scripts/b.yaml', lines('sequence:', '  - parallel: [{ manual: Inside }]'));
    write(
      'scripts/c.yaml',
      lines(
        'sequence:',
        '  - { id: x, manual: One, optional: true }',
        '  - { delay: 1s, after: x }',
      ),
    );
    write(
      'scripts/d.yaml',
      lines('sequence:', '  - { id: x, manual: One }', '  - { id: x, delay: 1s }'),
    );
    write('scripts/e.yaml', lines('sequence:', '  - { manual: One, help: main/nothing }'));
    // A time condition's `after` is a time of day: fine anywhere.
    write(
      'scripts/f.yaml',
      lines(
        'sequence:',
        "  - if: [{ condition: time, after: '22:00' }]",
        '    then: [{ delay: 1s }]',
      ),
    );
    setup();
    const found = service.issues().issues.map((i) => `${i.file}:${i.line} ${i.message}`);
    expect(found).toEqual([
      'scripts/a.yaml:2 after: no earlier step has the id "two"',
      'scripts/b.yaml:2 "manual" only works on top-level steps, not inside another action',
      'scripts/c.yaml:3 after: "x" is optional, so nothing can wait for it',
      'scripts/d.yaml:3 Another step already has the id "x"',
      'scripts/e.yaml:2 No help topic "main/nothing" (looked in help/)',
    ]);
  });
});

describe('retrying waits', () => {
  const powerOn = '  - { action: power.set, target: { entity: projector }, data: { state: "on" } }';
  const waitOn = "  - wait_template: \"{{ state('projector') == 'on' }}\"";
  const houseOn = '  - { action: switch.set, target: { entity: house }, data: { on: true } }';
  const powered = () => device.sent.filter((c) => c.entity === 'projector').length;

  it('resend the step before the wait, and go on once it works', async () => {
    write(
      'scripts/p.yaml',
      lines('sequence:', powerOn, waitOn, '    timeout: 10s', '    on_timeout: retry', houseOn),
    );
    setup();
    await start('script.p');
    await settle();
    expect(powered()).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(powered()).toBe(2);
    const step = run('script.p')!.steps[1]!;
    expect(step).toMatchObject({ status: 'doing', retry: { attempt: 1, of: 2 } });
    expect(step.attempts?.map((a) => a.message)).toEqual([
      'Wait timed out; resending "power.set projector"',
    ]);
    device.warm('projector');
    await settle();
    expect(on('house')).toBe(true);
    expect(run('script.p')).toMatchObject({ state: 'done' });
    expect(run('script.p')!.steps[1]).toMatchObject({ status: 'done', retry: { attempt: 1 } });
  });

  it('stop the run when the retries run out, or go on if the step says so', async () => {
    write(
      'scripts/abort.yaml',
      lines('sequence:', powerOn, waitOn, '    timeout: 10s', '    on_timeout: retry', houseOn),
    );
    write(
      'scripts/go_on.yaml',
      lines(
        'sequence:',
        powerOn,
        waitOn,
        '    alias: Projector warm',
        '    timeout: 10s',
        '    on_timeout: retry',
        '    retries: 1',
        '    continue_on_timeout: true',
        houseOn,
      ),
    );
    setup();
    await start('script.abort');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(powered()).toBe(3);
    expect(run('script.abort')).toMatchObject({
      state: 'failed',
      message: 'Timed out waiting, also after 2 retries',
    });
    expect(run('script.abort')!.steps[1]).toMatchObject({
      status: 'failed',
      retry: { attempt: 2, of: 2 },
    });
    expect(run('script.abort')!.steps[1]!.attempts).toHaveLength(2);
    expect(on('house')).toBe(false);

    device.sent = [];
    await start('script.go_on');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(powered()).toBe(2);
    expect(on('house')).toBe(true);
    expect(run('script.go_on')).toMatchObject({
      state: 'failed',
      message: 'Projector warm: Timed out waiting, also after 1 retry',
    });
  });

  it('resend from retry_from, inside a sequence or among top-level steps', async () => {
    write(
      'scripts/nested.yaml',
      lines(
        'sequence:',
        '  - alias: Projector',
        '    sequence:',
        '      - { alias: Amp, action: switch.set, target: { entity: amp }, data: { on: true } }',
        '      - { alias: Mute, action: mute.set, target: { entity: vip1 }, data: { muted: true } }',
        '      - { action: power.set, target: { entity: projector }, data: { state: "on" } }',
        "      - wait_template: \"{{ state('projector') == 'on' }}\"",
        '        timeout: 10s',
        '        on_timeout: retry',
        '        retries: 1',
        '        retry_from: Mute',
        '        continue_on_timeout: true',
        houseOn,
      ),
    );
    write(
      'scripts/top.yaml',
      lines(
        'sequence:',
        '  - { id: amp, action: switch.set, target: { entity: amp }, data: { on: true } }',
        powerOn,
        waitOn,
        '    timeout: 10s',
        '    on_timeout: retry',
        '    retries: 1',
        '    retry_from: amp',
      ),
    );
    setup();
    await start('script.nested');
    await vi.advanceTimersByTimeAsync(20_000);
    // It gives up on the projector, marks the step failed, and goes on.
    expect(device.sent.map((c) => c.entity)).toEqual([
      'amp',
      'vip1',
      'projector',
      'vip1',
      'projector',
      'house',
    ]);
    expect(run('script.nested')!.steps[0]).toMatchObject({
      status: 'failed',
      retry: { attempt: 1, of: 1 },
    });
    expect(run('script.nested')!.message).toBe('Projector: Timed out waiting, also after 1 retry');

    device.sent = [];
    await start('script.top');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(device.sent.map((c) => c.entity)).toEqual(['amp', 'projector', 'amp', 'projector']);
    // The resent steps keep their own status; the wait shows the retry.
    expect(run('script.top')!.steps.map((s) => s.status)).toEqual(['done', 'done', 'failed']);
  });

  it('can be stopped mid-retry', async () => {
    write(
      'scripts/p.yaml',
      lines(
        'sequence:',
        powerOn,
        waitOn,
        '    timeout: 10s',
        '    on_timeout: retry',
        '    retries: 5',
        houseOn,
      ),
    );
    setup();
    await start('script.p');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(powered()).toBe(2);
    await router.execute(
      { entityId: sys('script.p'), capability: 'run', action: 'stop' },
      userOrigin,
    );
    await settle();
    expect(run('script.p')?.state).toBe('cancelled');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(powered()).toBe(2);
    expect(on('house')).toBe(false);
  });

  it('report retries that have nothing to resend, or keys that don’t fit', () => {
    const retry = ['    timeout: 10s', '    on_timeout: retry'];
    write('scripts/a.yaml', lines('sequence:', waitOn, ...retry));
    write('scripts/b.yaml', lines('sequence:', powerOn, waitOn, ...retry, '    retry_from: nope'));
    write(
      'scripts/c.yaml',
      lines(
        'sequence:',
        waitOn,
        ...retry,
        '    retry_from: later',
        '  - { alias: later, delay: 1s }',
      ),
    );
    write(
      'scripts/d.yaml',
      lines('sequence:', '  - manual: Plug in the projector', waitOn, ...retry),
    );
    write(
      'scripts/e.yaml',
      lines(
        'sequence:',
        '  - parallel:',
        "      - wait_template: \"{{ state('projector') == 'on' }}\"",
        '        timeout: 10s',
        '        on_timeout: retry',
      ),
    );
    write(
      'scripts/f.yaml',
      lines('sequence:', powerOn, waitOn, '    timeout: 10s', '    retries: 3'),
    );
    write('scripts/g.yaml', lines('sequence:', powerOn, waitOn, '    on_timeout: abort'));
    write('scripts/h.yaml', lines('sequence:', powerOn, waitOn, ...retry, '    after: []'));
    write(
      'scripts/i.yaml',
      lines(
        'sequence:',
        waitOn,
        '    timeout: 1s',
        '    on_timeout: continue',
        '    continue_on_timeout: false',
      ),
    );
    setup();
    const found = service.issues().issues.map((i) => `${i.file}:${i.line} ${i.message}`);
    expect(found).toEqual([
      'scripts/a.yaml:4 on_timeout: retry resends the step before the wait, and there is none. Put the step to resend just before it, in the same list',
      'scripts/b.yaml:6 retry_from: no earlier step in the same list has the id or alias "nope"',
      'scripts/c.yaml:5 retry_from: "later" comes after the wait; it has to be earlier',
      'scripts/d.yaml:5 on_timeout: retry can’t resend a manual step ("Plug in the projector"): a person did it. Start the retry after it with retry_from',
      'scripts/e.yaml:5 on_timeout: retry has nothing to resend in a branch of its own. Make the branch a sequence: the step to resend, then the wait',
      'scripts/f.yaml:5 sequence.1.retries: retries only works with on_timeout: retry',
      'scripts/g.yaml:4 sequence.1.on_timeout: on_timeout needs a timeout: without one the wait never times out',
      'scripts/h.yaml:5 on_timeout: retry doesn’t work on a step with after. Put the wait and the steps it resends in a sequence',
      'scripts/i.yaml:5 sequence.0.continue_on_timeout: on_timeout: continue already says what happens; leave out continue_on_timeout',
    ]);
  });
});
