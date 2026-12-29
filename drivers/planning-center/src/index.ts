/**
 * Planning Center Services driver (see README.md): the order of service of one service type's
 * current plan, its notes, and Services Live.
 *
 * Planning Center has no push for a Personal Access Token, so everything is polled: Live every few
 * seconds around a service, the items less often and whenever Live moves. Only `next`, `previous`
 * and the control switch send anything, and only when the admin allowed it.
 */
import {
  DriverError,
  defineDriver,
  slugify,
  type CapabilityState,
  type DriverContext,
  type DriverInstance,
  type LocalCommand,
  type LocalEntityDefinition,
  type StatefulCapabilityType,
} from '@enlighten/core';
import { reasonOf } from '@enlighten/driver-kit';
import {
  ApiError,
  OfflineError,
  PlanningCenterApi,
  RateLimitedError,
  type Document,
  type Resource,
} from './api.ts';
import { manifest } from './manifest.ts';
import {
  browsePlan,
  currentPlan,
  isNear,
  itemClock,
  nextItem,
  parseItems,
  parseLive,
  parsePlans,
  sequenceItems,
  shownPlanTime,
  type Live,
  type Plan,
  type PlanItem,
} from './plan.ts';

export interface Timings {
  requestTimeoutMs: number;
  /** How often to ask where Live is, around a service or while Live runs. */
  livePollMs: number;
  /** ...and otherwise. */
  idlePollMs: number;
  /** How often to read the items and notes, which people edit until the last minute. */
  itemsPollMs: number;
  /** How often to read the list of plans and note categories. */
  plansPollMs: number;
}

const DEFAULT_TIMINGS: Timings = {
  requestTimeoutMs: 8_000,
  livePollMs: 3_000,
  idlePollMs: 15_000,
  itemsPollMs: 30_000,
  plansPollMs: 5 * 60_000,
};

const BASE_URL = 'https://api.planningcenteronline.com/services/v2';
/** Unanswered polls in a row before the device counts as disconnected. */
const MAX_FAILURES = 3;
/** Plans that began this long ago are still listed. */
const PLANS_SINCE_MS = 2 * 86_400_000;
const PLANS_LISTED = 25;

const PLAN = 'plan';
const PLAN_SELECT = 'plan-select';
const CURRENT = 'current-item';
const NEXT = 'next-item';
const CLOCK = 'item-clock';
const STATE = 'live-state';
const CONTROLLER = 'live-controller';
const CONTROL = 'live-control';
const AUTO = 'auto';

const LIVE_QUERY = { include: 'items,current_item_time,controller' };

interface NoteCategory {
  key: string;
  name: string;
}

/** One connection's worth of state; a new one with every `init`. */
interface Session {
  api: PlanningCenterApi;
  serviceTypeId: string;
  allowControl: boolean;
  /** The person the token belongs to. */
  me: string | undefined;
  categories: NoteCategory[];
  plans: Plan[];
  plansAt: number;
  /** The plan someone picked, or undefined to follow the calendar. */
  picked: string | undefined;
  plan: Plan | undefined;
  items: PlanItem[];
  itemsAt: number;
  live: Live | undefined;
  failures: number;
  /** Goes up when a command starts and ends: a read from before then may be out of date. */
  epoch: number;
  timer: NodeJS.Timeout | undefined;
  /** What was last published, to send only changes. */
  published: Map<string, string>;
}

export function createPlanningCenterDriver(
  ctx: DriverContext,
  options: { timings?: Partial<Timings>; baseUrl?: string } = {},
): DriverInstance {
  const t = { ...DEFAULT_TIMINGS, ...options.timings };
  let current: Session | undefined;
  /** Which `init` is the latest, so one that `destroy` overtook doesn't start polling. */
  let attempt = 0;
  /** Commands run one at a time. */
  let queue: Promise<unknown> = Promise.resolve();

  // --- publishing ---------------------------------------------------------------------------

  function entitiesOf(s: Session): LocalEntityDefinition[] {
    return [
      { key: PLAN, name: 'Service order', capabilities: { sequence: { goTo: false }, browse: {} } },
      { key: PLAN_SELECT, name: 'Plan', capabilities: { 'source-select': {} } },
      { key: CURRENT, name: 'Current item', capabilities: { sensor: {} } },
      { key: NEXT, name: 'Next item', capabilities: { sensor: {} } },
      { key: CLOCK, name: 'Item time left', capabilities: { clock: {} } },
      { key: STATE, name: 'Services Live', capabilities: { sensor: {} } },
      { key: CONTROLLER, name: 'Live controlled by', capabilities: { sensor: {} } },
      ...(s.allowControl
        ? [{ key: CONTROL, name: 'Control of Live', capabilities: { switch: {} } }]
        : []),
      ...s.categories.map((c) => ({
        key: c.key,
        name: `${c.name} notes`,
        capabilities: { sensor: {} },
      })),
    ];
  }

  function declare(s: Session) {
    s.published.clear();
    ctx.setEntities(entitiesOf(s));
  }

  function put<C extends StatefulCapabilityType>(
    s: Session,
    key: string,
    capability: C,
    state: CapabilityState<C>,
  ) {
    const id = `${key}/${capability}`;
    const json = JSON.stringify(state);
    if (s.published.get(id) === json) return;
    s.published.set(id, json);
    ctx.updateState(key, capability, state);
  }

  function publishClock(s: Session) {
    const clock = itemClock(s.live, s.items, Date.now());
    // It runs by itself: only a new start, length or passing zero is news.
    const news = JSON.stringify([
      s.live?.itemId,
      s.live?.startedAt,
      clock.durationMs,
      clock.overrun,
    ]);
    if (s.published.get(CLOCK) === news) return;
    s.published.set(CLOCK, news);
    ctx.updateState(CLOCK, 'clock', clock);
  }

  function publish(s: Session) {
    const { live, items, plan } = s;
    const planTimeId = shownPlanTime(items, live);
    const index = items.findIndex((i) => i.id === live?.itemId);
    const item = items[index];
    put(s, PLAN, 'sequence', {
      index: item ? index : null,
      count: items.length,
      ...(plan ? { title: plan.label.slice(0, 500) } : {}),
      items: sequenceItems(items, live, planTimeId),
    });
    put(s, PLAN_SELECT, 'source-select', {
      selected: s.picked ?? AUTO,
      options: [
        { id: AUTO, label: 'Today’s or the next' },
        ...s.plans.map((p) => ({ id: p.id, label: p.label })),
      ],
    });
    put(s, CURRENT, 'sensor', { value: item?.title ?? null });
    put(s, NEXT, 'sensor', { value: nextItem(items, live, planTimeId)?.title ?? null });
    put(s, STATE, 'sensor', { value: live?.state ?? null });
    put(s, CONTROLLER, 'sensor', {
      value: live?.controller ? (live.controller.name ?? 'Someone') : null,
    });
    if (s.allowControl) put(s, CONTROL, 'switch', { on: isMine(s, live) });
    for (const category of s.categories) {
      const notes = item?.notes.filter((n) => n.category === category.name) ?? [];
      put(s, category.key, 'sensor', {
        value: notes.length ? notes.map((n) => n.content).join('\n') : null,
      });
    }
    publishClock(s);
  }

  // --- reading ------------------------------------------------------------------------------

  const typePath = (s: Session) => `/service_types/${s.serviceTypeId}`;
  function planPath(s: Session): string {
    if (!s.plan) throw new DriverError('unavailable', 'There is no upcoming plan');
    return `${typePath(s)}/plans/${s.plan.id}`;
  }

  async function findServiceType(api: PlanningCenterApi, wanted: string): Promise<string> {
    const { data } = await api.getAll('/service_types');
    const nameOf = (r: Resource) => String(r.attributes.name ?? '').trim();
    const found = wanted
      ? data.find((r) => r.id === wanted || nameOf(r).toLowerCase() === wanted.toLowerCase())
      : data.length === 1
        ? data[0]
        : undefined;
    if (found) return found.id;
    const names = data.map(nameOf).join(', ') || 'none';
    const message = wanted
      ? `There is no service type “${wanted}”. This account sees: ${names}`
      : `Choose a service type in the settings. This account sees: ${names}`;
    ctx.updateStatus('bad_config', message);
    throw new Error(message);
  }

  /** The person the token belongs to, to tell whether Enlighten has control. */
  async function readMe(api: PlanningCenterApi): Promise<string | undefined> {
    try {
      return (await api.get('/me')).data[0]?.id;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status === 401) throw error;
      ctx.log('warn', `Can’t tell whose token this is: ${error.message}`);
      return undefined;
    }
  }

  async function readCategories(s: Session): Promise<NoteCategory[]> {
    const { data } = await s.api.getAll(`${typePath(s)}/item_note_categories`);
    const used = new Set<string>();
    return data
      .filter((r) => !r.attributes.deleted_at && typeof r.attributes.name === 'string')
      .map((r) => {
        const name = String(r.attributes.name).trim();
        let key = `note-${slugify(name)}`;
        if (used.has(key)) key = `${key}-${r.id}`;
        used.add(key);
        return { key, name };
      });
  }

  const readPlans = async (s: Session): Promise<Plan[]> =>
    parsePlans(
      await s.api.get(`${typePath(s)}/plans`, {
        filter: 'after',
        after: new Date(Date.now() - PLANS_SINCE_MS).toISOString().slice(0, 10),
        order: 'sort_date',
        include: 'plan_times',
        per_page: PLANS_LISTED,
      }),
    );

  const readItems = async (s: Session): Promise<PlanItem[]> =>
    parseItems(await s.api.getAll(`${planPath(s)}/items`, { include: 'item_notes,item_times' }));

  function liveOf(doc: Document): Live {
    const live = parseLive(doc);
    if (!live) throw new OfflineError('Planning Center’s answer about Live makes no sense');
    return live;
  }
  const readLive = async (s: Session) => liveOf(await s.api.get(`${planPath(s)}/live`, LIVE_QUERY));

  /** The picked plan, or by the calendar; a plan that is live stays until Live ends. */
  function choosePlan(s: Session, plans: Plan[]): Plan | undefined {
    const kept = (id: string | undefined) => plans.find((p) => p.id === id);
    if (s.picked !== undefined) {
      const plan = kept(s.picked);
      if (plan) return plan;
      s.picked = undefined;
    }
    return (
      (s.live?.state === 'live' ? kept(s.plan?.id) : undefined) ?? currentPlan(plans, Date.now())
    );
  }

  function usePlan(s: Session, plan: Plan | undefined) {
    if (plan?.id !== s.plan?.id) {
      s.items = [];
      s.live = undefined;
      s.itemsAt = -Infinity;
    }
    s.plan = plan;
  }

  /** Read whatever is due. Anything a command overtook is thrown away and read again. */
  async function refresh(s: Session): Promise<void> {
    const { epoch } = s;
    const stale = () => s.epoch !== epoch;
    if (Date.now() - s.plansAt >= t.plansPollMs) {
      const [categories, plans] = await Promise.all([readCategories(s), readPlans(s)]);
      if (stale()) return;
      s.plans = plans;
      s.plansAt = Date.now();
      usePlan(s, choosePlan(s, plans));
      if (JSON.stringify(categories) !== JSON.stringify(s.categories)) {
        s.categories = categories;
        if (current === s) declare(s);
      }
    }
    if (!s.plan) return;

    const live = await readLive(s);
    if (stale()) return;
    const moved = live.itemId !== s.live?.itemId || live.state !== s.live?.state;
    s.live = live;
    if (moved || Date.now() - s.itemsAt >= t.itemsPollMs) {
      const items = await readItems(s);
      if (stale()) return;
      s.items = items;
      s.itemsAt = Date.now();
    }
  }

  function schedule(s: Session, ms: number) {
    clearTimeout(s.timer);
    if (current === s) s.timer = setTimeout(() => void poll(s), ms);
  }

  async function poll(s: Session): Promise<void> {
    const { epoch } = s;
    let wait = 0;
    try {
      await refresh(s);
      if (current !== s) return;
      s.failures = 0;
      publish(s);
    } catch (error) {
      if (current !== s) return;
      if (error instanceof RateLimitedError) {
        ctx.log('warn', error.message);
        wait = error.retryAfterMs;
      } else if (error instanceof ApiError && error.status === 401) {
        ctx.connectionLost(messageFor(error));
        return;
      } else if (error instanceof OfflineError) {
        if (++s.failures >= MAX_FAILURES) {
          ctx.connectionLost(error.message);
          return;
        }
      } else {
        ctx.log('warn', `Reading the plan failed: ${reasonOf(error)}`);
        // The plan may have been deleted: look again.
        if (error instanceof ApiError && error.status === 404) s.plansAt = -Infinity;
      }
    }
    // A command came between: it has scheduled its own read.
    if (s.epoch !== epoch) return;
    const busy = s.live?.state === 'live' || (s.plan && isNear(s.plan, Date.now()));
    schedule(s, Math.max(wait, busy ? t.livePollMs : t.idlePollMs));
  }

  // --- commands -----------------------------------------------------------------------------

  function messageFor(error: ApiError): string {
    if (error.status === 401) return 'Planning Center doesn’t accept the Client ID and Secret';
    if (error.status === 403) return `The token’s owner isn’t allowed to do that: ${error.message}`;
    return `Planning Center refused: ${error.message}`;
  }

  function commandError(error: unknown): DriverError {
    if (error instanceof DriverError) return error;
    if (error instanceof ApiError) return new DriverError('device_error', messageFor(error));
    if (error instanceof OfflineError || error instanceof RateLimitedError) {
      return new DriverError('unavailable', error.message);
    }
    return new DriverError('device_error', reasonOf(error));
  }

  function isMine(s: Session, live: Live | undefined): boolean {
    const id = live?.controller?.id;
    return id !== undefined && id === s.me;
  }

  /**
   * Planning Center has one action for control: it frees Live when anyone has it, and takes it
   * when nobody does. So read who has it before each press, never press blindly.
   */
  async function toggleControl(s: Session): Promise<Live> {
    await s.api.post(`${planPath(s)}/live/toggle_control`);
    return (s.live = await readLive(s));
  }

  async function takeControl(s: Session, evenFromSomeone: boolean): Promise<void> {
    let live = (s.live = await readLive(s));
    if (isMine(s, live)) return;
    if (live.controller) {
      const who = live.controller.name ?? 'Someone else';
      if (!evenFromSomeone) {
        throw new DriverError(
          'unavailable',
          `${who} is running Services Live. Take control first.`,
        );
      }
      live = await toggleControl(s);
      if (live.controller) {
        throw new DriverError('device_error', `Can’t take control of Live from ${who}`);
      }
    }
    live = await toggleControl(s);
    if (!live.controller) {
      throw new DriverError(
        'device_error',
        'Planning Center didn’t give Enlighten control of Live',
      );
    }
    // Nobody had it and we just took it, so when `/me` didn't say who we are, this does.
    s.me ??= live.controller.id;
    if (!isMine(s, live)) {
      throw new DriverError('device_error', 'Someone else took control of Live first');
    }
  }

  async function releaseControl(s: Session): Promise<void> {
    s.live = await readLive(s);
    if (isMine(s, s.live)) await toggleControl(s);
  }

  async function carryOut(s: Session, command: LocalCommand): Promise<void> {
    if (command.entity === PLAN_SELECT && command.capability === 'source-select') {
      const { option } = command.params;
      if (option !== AUTO && !s.plans.some((p) => p.id === option)) {
        throw new DriverError('invalid_params', 'That plan is no longer in the list');
      }
      s.picked = option === AUTO ? undefined : option;
      // “auto” goes back to the calendar, even from a plan that is live.
      usePlan(s, option === AUTO ? currentPlan(s.plans, Date.now()) : choosePlan(s, s.plans));
      return;
    }

    const isStep = command.entity === PLAN && command.capability === 'sequence';
    const isControl = command.entity === CONTROL && command.capability === 'switch';
    if (!isStep && !isControl) {
      throw new DriverError('unsupported', `${command.entity} can’t ${command.action}`);
    }
    if (isStep && command.action === 'go') {
      throw new DriverError('unsupported', 'Services Live only moves one item at a time');
    }
    if (!s.allowControl) {
      throw new DriverError(
        'unsupported',
        'Running Services Live is turned off for this device, under Admin › Devices',
      );
    }
    if (isControl) {
      const on = command.action === 'toggle' ? !isMine(s, s.live) : command.params.on;
      await (on ? takeControl(s, true) : releaseControl(s));
      return;
    }
    await takeControl(s, false);
    const action = command.action === 'next' ? 'go_to_next_item' : 'go_to_previous_item';
    s.live = liveOf(await s.api.post(`${planPath(s)}/live/${action}`, LIVE_QUERY));
    // The item just left has its time now.
    s.itemsAt = -Infinity;
  }

  async function run(command: LocalCommand): Promise<void> {
    const s = current;
    if (!s) throw new DriverError('unavailable', 'Not connected to Planning Center');
    s.epoch++;
    clearTimeout(s.timer);
    try {
      await carryOut(s, command);
      if (current === s) publish(s);
    } catch (error) {
      throw commandError(error);
    } finally {
      s.epoch++;
      schedule(s, 0);
    }
  }

  // --- the instance -------------------------------------------------------------------------

  return {
    async init(config, secrets) {
      const mine = ++attempt;
      const api = new PlanningCenterApi({
        baseUrl: options.baseUrl ?? BASE_URL,
        applicationId: String(config.applicationId ?? '').trim(),
        secret: String(secrets.secret ?? '').trim(),
        timeoutMs: t.requestTimeoutMs,
      });
      try {
        const wanted = String(config.serviceType ?? '').trim();
        const serviceTypeId = await findServiceType(api, wanted);
        const s: Session = {
          api,
          serviceTypeId,
          allowControl: config.allowControl === true,
          me: await readMe(api),
          categories: [],
          plans: [],
          plansAt: -Infinity,
          picked: undefined,
          plan: undefined,
          items: [],
          itemsAt: -Infinity,
          live: undefined,
          failures: 0,
          epoch: 0,
          timer: undefined,
          published: new Map(),
        };
        await refresh(s);
        if (mine !== attempt) return;
        current = s;
        declare(s);
        publish(s);
        schedule(s, t.livePollMs);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.status === 401) ctx.updateStatus('authentication_failure', messageFor(error));
        if (error.status === 403) ctx.updateStatus('insufficient_permissions', messageFor(error));
        throw new Error(messageFor(error), { cause: error });
      }
    },

    async destroy() {
      attempt++;
      clearTimeout(current?.timer);
      current = undefined;
    },

    handleCommand(command) {
      const done = queue.then(() => run(command));
      queue = done.catch(() => {});
      return done;
    },

    async handleBrowse({ entity, path }) {
      const s = current;
      if (!s) throw new DriverError('unavailable', 'Not connected to Planning Center');
      if (entity !== PLAN) throw new DriverError('unsupported', `${entity} can’t be browsed`);
      const answer = browsePlan(path, s.plan?.label ?? 'No upcoming plan', s.items, s.live);
      if (!answer) throw new DriverError('not_found', 'That item is no longer in the plan');
      return answer;
    },
  };
}

export default defineDriver({ manifest, create: (ctx) => createPlanningCenterDriver(ctx) });
