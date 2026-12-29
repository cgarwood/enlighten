/**
 * A small read-mostly client for the Planning Center Services API (JSON:API over HTTPS, signed in
 * with a Personal Access Token). After a 429 nothing is sent until its Retry-After has passed.
 * Nothing is retried here: moving Services Live on twice is worse than not at all.
 */
import { reasonOf } from '@enlighten/driver-kit';

export type Attributes = Record<string, unknown>;

export interface Resource {
  type: string;
  id: string;
  attributes: Attributes;
  relationships: Record<string, { data?: unknown } | undefined>;
  links: Record<string, unknown>;
}

export interface Document {
  data: Resource[];
  included: Resource[];
  /** Where the next page starts, if there is one. */
  nextOffset: number | undefined;
}

/** No answer: no internet, or Planning Center is down. */
export class OfflineError extends Error {}

export class RateLimitedError extends Error {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super(`Planning Center asked to slow down. Try again in ${Math.ceil(retryAfterMs / 1000)} s.`);
    this.retryAfterMs = retryAfterMs;
  }
}

/** An error answer. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The documented version the driver was written against. */
const API_VERSION = '2018-11-01';
const DEFAULT_RETRY_AFTER_S = 20;
const PAGE = 100;
const MAX_PAGES = 10;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function resource(value: unknown): Resource | undefined {
  if (!isObject(value) || typeof value.type !== 'string') return undefined;
  if (typeof value.id !== 'string' && typeof value.id !== 'number') return undefined;
  return {
    type: value.type,
    id: String(value.id),
    attributes: isObject(value.attributes) ? value.attributes : {},
    relationships: isObject(value.relationships)
      ? (value.relationships as Resource['relationships'])
      : {},
    links: isObject(value.links) ? value.links : {},
  };
}

const resources = (value: unknown): Resource[] =>
  (Array.isArray(value) ? value : [value]).flatMap((v) => resource(v) ?? []);

/** The ids a relationship points at; empty when it is null or missing. */
export function related(from: Resource, name: string): string[] {
  return resources(from.relationships[name]?.data).map((r) => r.id);
}

export type Query = Record<string, string | number>;

export class PlanningCenterApi {
  readonly #baseUrl: string;
  readonly #authorization: string;
  readonly #timeoutMs: number;
  #blockedUntil = 0;

  constructor(options: {
    baseUrl: string;
    applicationId: string;
    secret: string;
    timeoutMs: number;
  }) {
    this.#baseUrl = options.baseUrl.replace(/\/$/, '');
    this.#timeoutMs = options.timeoutMs;
    const login = `${options.applicationId}:${options.secret}`;
    this.#authorization = `Basic ${Buffer.from(login).toString('base64')}`;
  }

  get(path: string, query?: Query): Promise<Document> {
    return this.#request('GET', path, query);
  }

  post(path: string, query?: Query): Promise<Document> {
    return this.#request('POST', path, query);
  }

  /** Every page of a list. */
  async getAll(path: string, query: Query = {}): Promise<Document> {
    const all: Document = { data: [], included: [], nextOffset: undefined };
    let offset = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const next = await this.get(path, { ...query, per_page: PAGE, offset });
      all.data.push(...next.data);
      all.included.push(...next.included);
      if (next.nextOffset === undefined || next.nextOffset <= offset) break;
      offset = next.nextOffset;
    }
    return all;
  }

  async #request(method: string, path: string, query: Query = {}): Promise<Document> {
    const wait = this.#blockedUntil - Date.now();
    if (wait > 0) throw new RateLimitedError(wait);

    const url = new URL(`${this.#baseUrl}${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    let response: Response;
    let text: string;
    try {
      response = await fetch(url, {
        method,
        headers: {
          accept: 'application/json',
          authorization: this.#authorization,
          'user-agent': 'Enlighten',
          'x-pco-api-version': API_VERSION,
        },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      text = await response.text();
    } catch (error) {
      throw new OfflineError(`Can’t reach Planning Center: ${reasonOf(error)}`);
    }

    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      const ms = (seconds > 0 ? seconds : DEFAULT_RETRY_AFTER_S) * 1000;
      this.#blockedUntil = Date.now() + ms;
      throw new RateLimitedError(ms);
    }
    if (response.status >= 500) {
      throw new OfflineError(`Planning Center has a problem (it answered ${response.status})`);
    }
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = undefined;
    }
    if (!response.ok) {
      const first: unknown =
        isObject(body) && Array.isArray(body.errors) ? body.errors[0] : undefined;
      const detail = isObject(first) ? (first.detail ?? first.title) : undefined;
      throw new ApiError(
        response.status,
        typeof detail === 'string' ? detail : `Planning Center answered ${response.status}`,
      );
    }
    if (!isObject(body)) throw new OfflineError('Planning Center’s answer makes no sense');
    const meta = isObject(body.meta) && isObject(body.meta.next) ? body.meta.next : undefined;
    return {
      data: resources(body.data),
      included: resources(body.included),
      nextOffset: typeof meta?.offset === 'number' ? meta.offset : undefined,
    };
  }
}
