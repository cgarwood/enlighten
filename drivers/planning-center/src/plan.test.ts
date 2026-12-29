import { describe, expect, it } from 'vitest';
import type { Resource } from './api.ts';
import {
  browsePlan,
  currentPlan,
  duration,
  nextItem,
  parseLive,
  parsePlans,
  sequenceItems,
  type Plan,
  type PlanItem,
} from './plan.ts';

const HOUR = 3_600_000;
const item = (id: string, more: Partial<PlanItem> = {}): PlanItem => ({
  id,
  title: `Item ${id}`,
  header: false,
  lengthMs: 60_000,
  key: undefined,
  description: undefined,
  notes: [],
  times: [],
  ...more,
});

describe('plans', () => {
  it('stays on a plan until an hour after its planned end', () => {
    const plan = (id: string, startsAt: number): Plan => ({
      id,
      label: id,
      startsAt,
      endsAt: startsAt + HOUR,
    });
    const plans = [
      { id: 'x', label: 'x', startsAt: undefined, endsAt: undefined },
      plan('a', 0),
      plan('b', 100 * HOUR),
    ];
    expect(currentPlan(plans, -HOUR)?.id).toBe('a');
    expect(currentPlan(plans, 1.9 * HOUR)?.id).toBe('a');
    expect(currentPlan(plans, 2.1 * HOUR)?.id).toBe('b');
    expect(currentPlan(plans, 200 * HOUR)).toBeUndefined();
  });

  it('goes by the service times, not rehearsals', () => {
    const time = (id: string, time_type: string, starts_at: string): Resource => ({
      type: 'PlanTime',
      id,
      attributes: { time_type, starts_at, ends_at: null },
      relationships: {},
      links: {},
    });
    const [plan] = parsePlans({
      data: [
        {
          type: 'Plan',
          id: '1',
          attributes: { dates: 'May 2', series_title: 'Series' },
          relationships: {
            plan_times: {
              data: [
                { type: 'PlanTime', id: 'r' },
                { type: 'PlanTime', id: 's' },
              ],
            },
          },
          links: {},
        },
      ],
      included: [
        time('r', 'rehearsal', '2027-05-01T18:00:00Z'),
        time('s', 'service', '2027-05-02T10:00:00Z'),
      ],
      nextOffset: undefined,
    });
    expect(plan).toEqual({
      id: '1',
      label: 'May 2 · Series',
      startsAt: Date.parse('2027-05-02T10:00:00Z'),
      endsAt: Date.parse('2027-05-02T12:00:00Z'),
    });
  });
});

describe('items', () => {
  it('formats lengths', () => {
    expect([0, 59_600, 300_000, 3_750_000].map(duration)).toEqual([
      '0:00',
      '1:00',
      '5:00',
      '1:02:30',
    ]);
  });

  it('skips headers and items left out of this service', () => {
    const times = [
      { planTimeId: '9am', startedAt: undefined, endedAt: undefined, excluded: true },
      { planTimeId: '11am', startedAt: undefined, endedAt: undefined, excluded: false },
    ];
    const items = [item('a'), item('h', { header: true }), item('b', { times }), item('c')];
    const live = {
      state: 'live' as const,
      itemId: 'a',
      planTimeId: '9am',
      startedAt: 0,
      controller: undefined,
    };
    expect(nextItem(items, live, '9am')?.id).toBe('c');
    expect(nextItem(items, live, '11am')?.id).toBe('b');
    expect(sequenceItems(items, live, '9am')[2]).toMatchObject({ enabled: false });
  });

  it('keeps the lines of a note, and cuts one too long for a row', () => {
    const notes = [{ category: 'Audio', content: `One\r\n\r\n${'x'.repeat(600)}` }];
    const answer = browsePlan('item:a', 'Plan', [item('a', { notes })], undefined)!;
    expect(answer.items.map((i) => i.label.length)).toEqual([5, 3, 500, 100]);
    expect(new Set(answer.items.map((i) => i.path)).size).toBe(4);
  });
});

describe('Live', () => {
  const live = (controller: unknown) =>
    parseLive({
      data: [{ type: 'Live', id: '1', attributes: {}, relationships: {}, links: { controller } }],
      included: [],
      nextOffset: undefined,
    });

  it('tells nobody in control from somebody it can’t name', () => {
    expect(live(null)?.controller).toBeUndefined();
    expect(live('https://x/people/42')?.controller).toEqual({ id: '42', name: undefined });
    expect(live('https://x/live/1/controller')?.controller).toEqual({
      id: undefined,
      name: undefined,
    });
  });
});
