/** Planning Center's answers as plans, items and the state of Services Live. Pure functions. */
import type { BrowseItem, BrowseResult, ClockState, SequenceItem } from '@enlighten/core';
import { related, type Document, type Resource } from './api.ts';

export interface Plan {
  id: string;
  label: string;
  /** Its first and last service times, in epoch ms; undefined for a plan without any. */
  startsAt: number | undefined;
  endsAt: number | undefined;
}

export interface Note {
  category: string;
  content: string;
}

/** An item in one of the plan's times: a plan with two services has two for each item. */
export interface ItemTime {
  planTimeId: string | undefined;
  startedAt: number | undefined;
  endedAt: number | undefined;
  /** Left out of this service. */
  excluded: boolean;
}

export interface PlanItem {
  id: string;
  title: string;
  header: boolean;
  lengthMs: number;
  key: string | undefined;
  description: string | undefined;
  notes: Note[];
  times: ItemTime[];
}

export interface Live {
  state: 'not started' | 'live' | 'ended';
  itemId: string | undefined;
  planTimeId: string | undefined;
  startedAt: number | undefined;
  /** Who runs it; undefined when nobody does. */
  controller: { id: string | undefined; name: string | undefined } | undefined;
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

const time = (value: unknown): number | undefined => {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? undefined : ms;
};

/** How long a plan without an end time is taken to last. */
const DEFAULT_LENGTH_MS = 2 * 3_600_000;

export function parsePlans({ data, included }: Document): Plan[] {
  return data.map((plan) => {
    const times = related(plan, 'plan_times')
      .flatMap((id) => included.find((r) => r.type === 'PlanTime' && r.id === id) ?? [])
      .filter((t) => t.attributes.time_type === 'service');
    const starts = times.flatMap((t) => time(t.attributes.starts_at) ?? []);
    const ends = times.flatMap((t) => time(t.attributes.ends_at) ?? []);
    const last = starts.length ? Math.max(...starts) : time(plan.attributes.last_time_at);
    const name = text(plan.attributes.title) ?? text(plan.attributes.series_title);
    return {
      id: plan.id,
      label: [text(plan.attributes.dates) ?? 'No date', name].filter(Boolean).join(' · '),
      startsAt: starts.length ? Math.min(...starts) : time(plan.attributes.sort_date),
      endsAt: ends.length
        ? Math.max(...ends, last ?? 0)
        : last === undefined
          ? undefined
          : last + DEFAULT_LENGTH_MS,
    };
  });
}

/** A plan stays the current one for this long after its planned end. */
const LINGER_MS = 3_600_000;

/** The plan that is on now, or else the next one. `plans` are in date order. */
export function currentPlan(plans: Plan[], now: number): Plan | undefined {
  return plans.find((p) => p.endsAt !== undefined && p.endsAt + LINGER_MS > now);
}

/** Whether a service is on or within the hour, so that Live is worth watching closely. */
export function isNear(plan: Plan, now: number): boolean {
  return (
    plan.startsAt !== undefined &&
    plan.endsAt !== undefined &&
    now > plan.startsAt - LINGER_MS &&
    now < plan.endsAt + LINGER_MS
  );
}

function parseTime(value: Resource): ItemTime {
  return {
    planTimeId: related(value, 'plan_time')[0],
    startedAt: time(value.attributes.live_start_at),
    endedAt: time(value.attributes.live_end_at),
    excluded: value.attributes.exclude === true,
  };
}

export function parseItems({ data, included }: Document): PlanItem[] {
  /** What belongs to an item, whichever of the two says so. */
  const of = (item: Resource, type: string, relationship: string) => {
    const ids = new Set(related(item, relationship));
    return included.filter(
      (r) => r.type === type && (ids.has(r.id) || related(r, 'item')[0] === item.id),
    );
  };
  return data.map((item) => ({
    id: item.id,
    title: text(item.attributes.title) ?? 'Untitled',
    header: item.attributes.item_type === 'header',
    lengthMs: typeof item.attributes.length === 'number' ? item.attributes.length * 1000 : 0,
    key: text(item.attributes.key_name),
    description: text(item.attributes.description),
    notes: of(item, 'ItemNote', 'item_notes').flatMap((note) => {
      const content = text(note.attributes.content);
      return content ? [{ category: text(note.attributes.category_name) ?? 'Note', content }] : [];
    }),
    times: of(item, 'ItemTime', 'item_times').map(parseTime),
  }));
}

/**
 * Where Live is. Before the start there is no current item time; at the end there is one that
 * belongs to no item.
 */
export function parseLive({ data, included }: Document): Live | undefined {
  const live = data[0];
  if (live?.type !== 'Live') return undefined;

  const timeId = related(live, 'current_item_time')[0];
  const current = included.find((r) => r.type === 'ItemTime' && r.id === timeId);
  const itemId = current && related(current, 'item')[0];

  // The link is null when nobody has control. Its address may or may not end in the person's id.
  const link = live.links.controller;
  const linked = related(live, 'controller')[0];
  const id = linked ?? (typeof link === 'string' ? /\/(\d+)$/.exec(link)?.[1] : undefined);
  const person =
    id === undefined ? undefined : included.find((r) => r.id === id && 'full_name' in r.attributes);
  return {
    state: timeId === undefined ? 'not started' : itemId === undefined ? 'ended' : 'live',
    itemId,
    planTimeId: current && related(current, 'plan_time')[0],
    startedAt: current && time(current.attributes.live_start_at),
    controller:
      linked !== undefined || typeof link === 'string'
        ? { id, name: text(person?.attributes.full_name) }
        : undefined,
  };
}

/** The service to show times for: the one Live is in, or else the one it was last in. */
export function shownPlanTime(items: PlanItem[], live: Live | undefined): string | undefined {
  if (live?.planTimeId !== undefined) return live.planTimeId;
  let latest: ItemTime | undefined;
  for (const t of items.flatMap((i) => i.times)) {
    if (t.startedAt !== undefined && t.startedAt > (latest?.startedAt ?? 0)) latest = t;
  }
  return latest?.planTimeId;
}

const timeIn = (item: PlanItem, planTimeId: string | undefined) =>
  item.times.find((t) => t.planTimeId === planTimeId);

/** The item after the live one (or the first), without headers and items left out. */
export function nextItem(
  items: PlanItem[],
  live: Live | undefined,
  planTimeId: string | undefined,
): PlanItem | undefined {
  if (!live || live.state === 'ended') return undefined;
  const at = items.findIndex((i) => i.id === live.itemId);
  if (live.state === 'live' && at < 0) return undefined;
  return items.slice(at + 1).find((i) => !i.header && !timeIn(i, planTimeId)?.excluded);
}

/** 5:00, or 1:02:30. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/** "5:00", or "5:00 · took 5:10" once Live has moved past it. */
function lengths(item: PlanItem, live: Live | undefined, planTimeId: string | undefined): string {
  const t = timeIn(item, planTimeId);
  const over = item.id !== live?.itemId && t?.startedAt !== undefined && t.endedAt !== undefined;
  const planned = duration(item.lengthMs);
  return over ? `${planned} · took ${duration(t.endedAt! - t.startedAt!)}` : planned;
}

export function sequenceItems(
  items: PlanItem[],
  live: Live | undefined,
  planTimeId: string | undefined,
): SequenceItem[] {
  return items.map((item) => {
    const label = item.title.slice(0, 500);
    if (item.header) return { id: item.id, label, header: true };
    const notes = item.notes.map((n) => `${n.category}: ${n.content}`);
    return {
      id: item.id,
      label,
      text: [lengths(item, live, planTimeId), ...notes].join('\n').slice(0, 4000),
      ...(timeIn(item, planTimeId)?.excluded ? { enabled: false } : {}),
    };
  });
}

/** Counts down the live item's planned length, and on past zero. */
export function itemClock(live: Live | undefined, items: PlanItem[], now: number): ClockState {
  const item = items.find((i) => i.id === live?.itemId);
  if (!item || live?.startedAt === undefined) return { kind: 'countdown', ms: 0, at: now, rate: 0 };
  const ms = item.lengthMs - (now - live.startedAt);
  return {
    kind: 'countdown',
    ms,
    at: now,
    rate: -1,
    durationMs: item.lengthMs,
    ...(ms < 0 ? { overrun: true } : {}),
  };
}

const ITEM_PATH = 'item:';

/** The plan's items; opening one gives its notes. Undefined for an item that isn't there. */
export function browsePlan(
  path: string | null,
  title: string,
  items: PlanItem[],
  live: Live | undefined,
): BrowseResult | undefined {
  const planTimeId = shownPlanTime(items, live);
  if (path === null) {
    return {
      path,
      title: title.slice(0, 500),
      items: items.map((item) => ({
        path: `${ITEM_PATH}${item.id}`,
        label: item.title.slice(0, 500),
        ...(item.header
          ? { header: true }
          : {
              detail: lengths(item, live, planTimeId),
              folder: true,
              active: item.id === live?.itemId,
            }),
      })),
    };
  }
  const item = items.find((i) => `${ITEM_PATH}${i.id}` === path);
  if (!item) return undefined;

  const rows: BrowseItem[] = [];
  const section = (heading: string, content: string) => {
    rows.push({ path: `${path}:${rows.length}`, label: heading.slice(0, 500), header: true });
    // Notes keep their lines; a very long line is cut into rows a panel accepts.
    for (const line of content.split(/\r?\n/).filter((l) => l.trim())) {
      for (const part of line.match(/.{1,500}/gu) ?? []) {
        rows.push({ path: `${path}:${rows.length}`, label: part });
      }
    }
  };
  if (item.key) section('Key', item.key);
  if (item.description) section('Description', item.description);
  for (const note of item.notes) section(note.category, note.content);
  return {
    path,
    title: item.title.slice(0, 500),
    parent: null,
    detail: lengths(item, live, planTimeId),
    items: rows,
  };
}
