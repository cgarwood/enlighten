/** The driver against a fake Planning Center (see fake-planning-center.ts for what it can't prove). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DriverInstance, LocalCommand } from '@enlighten/core';
import { recordingContext, until, type DriverRecord } from '@enlighten/driver-kit/testing';
import { createPlanningCenterDriver } from '../src/index.ts';
import { APP_ID, FakePlanningCenter, ME, OTHER, SECRET } from './fake-planning-center.ts';

const command = (entity: string, capability: string, action: string, params = {}) =>
  ({ entity, capability, action, params }) as LocalCommand;
const NEXT = command('plan', 'sequence', 'next');
const PREVIOUS = command('plan', 'sequence', 'previous');
const control = (on: boolean) => command('live-control', 'switch', 'set', { on });
const pick = (option: string) => command('plan-select', 'source-select', 'select', { option });

describe('Planning Center driver', () => {
  let pco: FakePlanningCenter;
  let driver: DriverInstance;
  let record: DriverRecord;

  const start = async (config: Record<string, unknown> = {}, secret = SECRET) => {
    const recording = recordingContext();
    record = recording.record;
    driver = createPlanningCenterDriver(recording.ctx, {
      baseUrl: pco.url,
      timings: {
        requestTimeoutMs: 500,
        livePollMs: 15,
        idlePollMs: 15,
        itemsPollMs: 60,
        plansPollMs: 100,
      },
    });
    await driver.init({ applicationId: APP_ID, ...config }, { secret });
  };
  const state = (key: string, capability = 'sensor') =>
    record.state.get(`${key}/${capability}`) as Record<string, unknown>;
  const value = (key: string) => state(key).value;
  const rows = () => state('plan', 'sequence').items as { label: string; text?: string }[];
  const posts = () => pco.requests.filter((r) => r.startsWith('POST'));

  beforeEach(async () => {
    pco = new FakePlanningCenter();
    await pco.start();
  });
  afterEach(async () => {
    await driver.destroy();
    await pco.stop();
  });

  it('shows the plan with its lengths and notes', async () => {
    await start();
    expect(record.entities.map((e) => e.key)).toEqual([
      'plan',
      'plan-select',
      'current-item',
      'next-item',
      'item-clock',
      'live-state',
      'live-controller',
      'note-audio',
      'note-lighting',
    ]);
    expect(state('plan', 'sequence')).toMatchObject({
      index: null,
      count: 4,
      title: 'December 27, 2026 · Hope',
    });
    expect(rows().slice(0, 2)).toEqual([
      { id: '10', label: 'Gathering', header: true },
      {
        id: '11',
        label: 'Welcome',
        text: '4:00\nAudio: Host on handheld 1\nLighting: House 75%',
      },
    ]);
    expect(value('live-state')).toBe('not started');
    expect(value('next-item')).toBe('Welcome');
    expect(state('item-clock', 'clock')).toMatchObject({ rate: 0 });
  });

  it('follows Live when someone else runs it, and shows how long items took', async () => {
    await start();
    pco.controller = OTHER;
    pco.move(1);
    pco.times.get('11')!.start -= 250_000;
    await until(() => value('current-item') === 'Welcome');
    expect(state('plan', 'sequence').index).toBe(1);
    expect(value('note-audio')).toBe('Host on handheld 1');
    expect(value('live-controller')).toBe('Pat Producer');
    // 4:00 planned, begun 4:10 ago.
    const clock = state('item-clock', 'clock') as { ms: number };
    expect(clock).toMatchObject({
      kind: 'countdown',
      rate: -1,
      durationMs: 240_000,
      overrun: true,
    });
    expect(clock.ms).toBeGreaterThan(-15_000);
    expect(clock.ms).toBeLessThanOrEqual(-10_000);

    pco.move(1);
    await until(() => value('current-item') === 'Opening song');
    await until(() => /^4:00 · took 4:1\d/.test(rows()[1]!.text!));
    expect(rows()[2]!.text).toMatch(/^5:00\n/);
    expect(value('note-lighting')).toBeNull();
    expect(value('next-item')).toBe('Message');

    pco.move(1);
    pco.move(1);
    await until(() => value('live-state') === 'ended');
    expect(value('current-item')).toBeNull();
    expect(value('next-item')).toBeNull();
    expect(posts()).toEqual([]);
  });

  it('picks up edited notes and a new note category', async () => {
    await start();
    pco.items[3]!.notes = [['Video', 'Clip at point two']];
    pco.categories = ['Audio', 'Lighting', 'Video'];
    await until(() => rows()[3]!.text === '30:00\nVideo: Clip at point two');
    await until(() => record.entities.some((e) => e.key === 'note-video'));
    pco.current = '13';
    await until(() => value('note-video') === 'Clip at point two');
  });

  it('only reads unless control is allowed', async () => {
    await start();
    await expect(driver.handleCommand(NEXT)).rejects.toThrow(/turned off for this device/);
    await expect(driver.handleCommand(control(true))).rejects.toThrow(/turned off/);
    expect(posts()).toEqual([]);
  });

  it('takes control when nobody has it, then moves, and lets go', async () => {
    await start({ allowControl: true });
    expect(state('live-control', 'switch')).toEqual({ on: false });
    await driver.handleCommand(NEXT);
    // Confirmed when the command ends, not at the next poll.
    expect(value('current-item')).toBe('Welcome');
    expect(state('live-control', 'switch')).toEqual({ on: true });
    await driver.handleCommand(NEXT);
    await driver.handleCommand(PREVIOUS);
    expect(value('current-item')).toBe('Welcome');
    expect(posts().map((r) => r.split('/').at(-1))).toEqual([
      'toggle_control',
      'go_to_next_item',
      'go_to_next_item',
      'go_to_previous_item',
    ]);
    await driver.handleCommand(control(false));
    expect(pco.controller).toBeNull();
    expect(state('live-control', 'switch')).toEqual({ on: false });
    // Letting go twice must not take it again.
    await driver.handleCommand(control(false));
    expect(pco.controller).toBeNull();
  });

  it('moves once for each press, however quick', async () => {
    await start({ allowControl: true });
    await Promise.all([driver.handleCommand(NEXT), driver.handleCommand(NEXT)]);
    expect(value('current-item')).toBe('Opening song');
    expect(pco.controller).toBe(ME);
  });

  it('never moves Live, or lets go, while someone else has control, but can take it', async () => {
    pco.controller = OTHER;
    await start({ allowControl: true });
    await expect(driver.handleCommand(NEXT)).rejects.toThrow(/Pat Producer is running/);
    await driver.handleCommand(control(false));
    expect(pco.controller).toBe(OTHER);
    expect(posts()).toEqual([]);
    await driver.handleCommand(control(true));
    expect(pco.controller).toBe(ME);
    expect(value('live-controller')).toBe('Booth Account');
  });

  it('learns who it is from taking control when /me doesn’t say', async () => {
    pco.knowsMe = false;
    await start({ allowControl: true });
    await driver.handleCommand(NEXT);
    expect(state('live-control', 'switch')).toEqual({ on: true });
    await driver.handleCommand(NEXT);
    expect(value('current-item')).toBe('Opening song');
  });

  it('switches to another plan and back', async () => {
    await start();
    await driver.handleCommand(pick('101'));
    expect(state('plan-select', 'source-select')).toMatchObject({ selected: '101' });
    expect(state('plan', 'sequence')).toMatchObject({ title: 'January 3, 2027', count: 0 });
    await driver.handleCommand(pick('auto'));
    await until(() => state('plan', 'sequence').count === 4);
    await expect(driver.handleCommand(pick('999'))).rejects.toThrow(/no longer in the list/);
  });

  it('gives an item’s notes when browsed', async () => {
    await start();
    const top = await driver.handleBrowse!({ entity: 'plan', path: null });
    expect(top.items[1]).toMatchObject({ label: 'Welcome', detail: '4:00', folder: true });
    const song = await driver.handleBrowse!({ entity: 'plan', path: top.items[2]!.path });
    expect(song.items.map((i) => i.label)).toEqual(['Key', 'G', 'Audio', 'Band in']);
    await expect(driver.handleBrowse!({ entity: 'plan', path: 'item:9' })).rejects.toThrow(
      /no longer in the plan/,
    );
  });

  it('says what is wrong with the settings', async () => {
    await expect(start({}, 'wrong')).rejects.toThrow(/doesn’t accept/);
    expect(record.statuses[0]).toMatch(/^authentication_failure/);
    pco.serviceTypes.push({ id: '2', name: 'Youth' });
    await expect(start()).rejects.toThrow(/sees: Sunday Morning, Youth/);
    expect(record.statuses[0]).toMatch(/^bad_config/);
    await expect(start({ serviceType: 'Evening' })).rejects.toThrow(/no service type “Evening”/);
    await start({ serviceType: 'sunday morning' });
  });

  it('reports a lost connection after several unanswered reads', async () => {
    await start();
    pco.offline = true;
    await until(() => record.lost.length > 0);
    expect(record.lost).toEqual([expect.stringContaining('Can’t reach Planning Center')]);
  });

  it('sends nothing after a 429 until its time has passed', async () => {
    await start({ allowControl: true });
    pco.rateLimitNext = 1;
    await until(() => record.logs.some((l) => l.includes('slow down')));
    const before = pco.requests.length;
    await expect(driver.handleCommand(NEXT)).rejects.toThrow(/Try again in 1 s/);
    expect(pco.requests.length).toBe(before);
    pco.move(1);
    await until(() => value('current-item') === 'Welcome');
    expect(record.lost).toEqual([]);
  });
});
