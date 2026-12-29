/**
 * A fake Planning Center Services: one service type with a plan of two services, on a local HTTP
 * server.
 *
 * Built from Planning Center's API documentation (version 2018-11-01), and for Services Live from
 * how Bitfocus Companion's module uses it, not from a real account. It can't prove the driver
 * reads real answers right. Guesses: moving Live without control is refused with 403; the end of
 * the service is an item time without an item; the controller link ends in the person's id.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { closeServer, listenLocally } from '@enlighten/driver-kit/testing';

export const APP_ID = 'app-id';
export const SECRET = 'app-secret';
export const ME = '900';
export const OTHER = '901';
const NAMES: Record<string, string> = { [ME]: 'Booth Account', [OTHER]: 'Pat Producer' };

interface FakeItem {
  id: string;
  title: string;
  type: string;
  length: number;
  notes: [category: string, content: string][];
}

const MINUTE = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ref = (type: string, id: string) => ({ data: { type, id } });

export class FakePlanningCenter {
  readonly #server = createServer((req, res) => this.#handle(req, res));
  port = 0;
  /** `METHOD /path` of every request, without the query. */
  readonly requests: string[] = [];
  /** Drop connections, as if the internet were down. */
  offline = false;
  secret = SECRET;
  /** Answer the next request with 429 and this Retry-After. */
  rateLimitNext: number | undefined;
  /** Whether `/me` exists. */
  knowsMe = true;

  serviceTypes = [{ id: '1', name: 'Sunday Morning' }];
  categories = ['Audio', 'Lighting'];
  startsAt = Date.now() + 10 * MINUTE;
  items: FakeItem[] = [
    { id: '10', title: 'Gathering', type: 'header', length: 0, notes: [] },
    {
      id: '11',
      title: 'Welcome',
      type: 'item',
      length: 240,
      notes: [
        ['Audio', 'Host on handheld 1'],
        ['Lighting', 'House 75%'],
      ],
    },
    { id: '12', title: 'Opening song', type: 'song', length: 300, notes: [['Audio', 'Band in']] },
    { id: '13', title: 'Message', type: 'item', length: 1800, notes: [] },
  ];
  controller: string | null = null;
  /** The live item, 'end' after the last, or undefined before the start. */
  current: string | undefined;
  /** Start and end per item, for the first service. */
  times = new Map<string, { start: number; end?: number }>();

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }
  async start() {
    this.port = await listenLocally(this.#server);
  }
  stop(): Promise<void> {
    return closeServer(this.#server);
  }

  /** Someone moves Live, here or on Planning Center's own page. */
  move(step: 1 | -1) {
    const order = [
      undefined,
      ...this.items.filter((i) => i.type !== 'header').map((i) => i.id),
      'end',
    ];
    const next = order[Math.min(Math.max(order.indexOf(this.current) + step, 0), order.length - 1)];
    const now = Date.now();
    const left = this.current === undefined ? undefined : this.times.get(this.current);
    if (left) left.end = now;
    if (next !== undefined) this.times.set(next, { start: now });
    this.current = next;
  }

  #itemTime(itemId: string) {
    const times = this.times.get(itemId);
    return {
      type: 'ItemTime',
      id: `t${itemId}`,
      attributes: {
        exclude: false,
        live_start_at: times ? iso(times.start) : null,
        live_end_at: times?.end ? iso(times.end) : null,
      },
      relationships: {
        item: itemId === 'end' ? { data: null } : ref('Item', itemId),
        plan_time: ref('PlanTime', '501'),
      },
    };
  }

  #live() {
    const time = this.current === undefined ? undefined : this.#itemTime(this.current);
    return {
      data: {
        type: 'Live',
        id: '100',
        attributes: { can_control: true, can_take_control: true },
        relationships: {
          current_item_time: { data: time ? { type: 'ItemTime', id: time.id } : null },
        },
        links: { controller: this.controller && `${this.url}/people/${this.controller}` },
      },
      included: [
        ...(time ? [time] : []),
        ...(this.controller
          ? [
              {
                type: 'Person',
                id: this.controller,
                attributes: { full_name: NAMES[this.controller] },
              },
            ]
          : []),
      ],
    };
  }

  #answer(request: string): unknown {
    const plan = '/service_types/1/plans/100';
    switch (request) {
      case 'GET /me':
        return this.knowsMe ? { data: { type: 'Person', id: ME, attributes: {} } } : undefined;
      case 'GET /service_types':
        return {
          data: this.serviceTypes.map(({ id, name }) => ({
            type: 'ServiceType',
            id,
            attributes: { name },
          })),
        };
      case 'GET /service_types/1/item_note_categories':
        return {
          data: this.categories.map((name, i) => ({
            type: 'ItemNoteCategory',
            id: String(i + 1),
            attributes: { name, deleted_at: null },
          })),
        };
      case 'GET /service_types/1/plans': {
        const week = 7 * 24 * 60 * MINUTE;
        const plans = [
          { id: '100', dates: 'December 27, 2026', title: 'Hope', at: this.startsAt },
          { id: '101', dates: 'January 3, 2027', title: null, at: this.startsAt + week },
        ];
        return {
          data: plans.map(({ id, dates, title, at }) => ({
            type: 'Plan',
            id,
            attributes: { dates, title, sort_date: iso(at), last_time_at: iso(at) },
            relationships: { plan_times: { data: [{ type: 'PlanTime', id: `${id}-1` }] } },
          })),
          included: plans.map(({ id, at }) => ({
            type: 'PlanTime',
            id: `${id}-1`,
            attributes: {
              time_type: 'service',
              starts_at: iso(at),
              ends_at: iso(at + 75 * MINUTE),
            },
          })),
        };
      }
      case `GET ${plan}/items`:
        return {
          data: this.items.map((i) => ({
            type: 'Item',
            id: i.id,
            attributes: {
              title: i.title,
              item_type: i.type,
              length: i.length,
              key_name: i.type === 'song' ? 'G' : null,
            },
          })),
          included: this.items.flatMap((i) => [
            this.#itemTime(i.id),
            ...i.notes.map(([category_name, content], n) => ({
              type: 'ItemNote',
              id: `${i.id}-${n}`,
              attributes: { category_name, content },
              relationships: { item: ref('Item', i.id) },
            })),
          ]),
        };
      case 'GET /service_types/1/plans/101/items':
        return { data: [], included: [] };
      case 'GET /service_types/1/plans/101/live':
        return {
          data: {
            type: 'Live',
            id: '101',
            attributes: {},
            relationships: { current_item_time: { data: null } },
            links: { controller: null },
          },
        };
      case `POST ${plan}/live/toggle_control`:
        this.controller = this.controller === null ? ME : null;
        return this.#live();
      case `GET ${plan}/live`:
        return this.#live();
      case `POST ${plan}/live/go_to_next_item`:
      case `POST ${plan}/live/go_to_previous_item`:
        if (this.controller !== ME) return 403;
        this.move(request.endsWith('next_item') ? 1 : -1);
        return this.#live();
      default:
        return undefined;
    }
  }

  #handle(req: IncomingMessage, res: ServerResponse) {
    if (this.offline) {
      req.socket.destroy();
      return;
    }
    const send = (status: number, body: unknown, headers = {}) =>
      res
        .writeHead(status, { 'content-type': 'application/json', ...headers })
        .end(JSON.stringify(body));
    const request = `${req.method} ${new URL(req.url!, this.url).pathname}`;
    this.requests.push(request);

    const login = Buffer.from(`${APP_ID}:${this.secret}`).toString('base64');
    if (req.headers.authorization !== `Basic ${login}`) {
      res.writeHead(401).end();
      return;
    }
    if (this.rateLimitNext !== undefined) {
      const after = this.rateLimitNext;
      this.rateLimitNext = undefined;
      send(429, { errors: [{ detail: 'Rate limit exceeded' }] }, { 'retry-after': String(after) });
      return;
    }
    const body = this.#answer(request);
    if (body === 403) send(403, { errors: [{ title: 'Forbidden', detail: 'Not in control' }] });
    else if (body === undefined) send(404, { errors: [{ title: 'Not Found' }] });
    else send(200, body);
  }
}
