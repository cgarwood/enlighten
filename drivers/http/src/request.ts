/**
 * Building a request from an `http.request` command and the device's settings. Pure, so the
 * rules that keep a request on its device are easy to test.
 */
import { DriverError, type CapabilityActionParams } from '@enlighten/core';

export type RequestParams = CapabilityActionParams<'http', 'request'>;

export interface Auth {
  username: string;
  password: string;
  token: string;
  apiKeyHeader: string;
  apiKey: string;
}

export interface BuiltRequest {
  url: URL;
  init: { method: string; headers: Headers; body?: string };
}

/** Check the configured base URL. Never repeats it, as a wrong one may hold a password. */
export function parseBaseUrl(text: string): URL {
  if (!URL.canParse(text)) throw new Error('The base URL is not a valid URL');
  const url = new URL(text);
  if (url.username !== '' || url.password !== '') {
    throw new Error(
      'Take the login out of the base URL and use the user name and password fields instead',
    );
  }
  return url;
}

/**
 * A ".." segment next to a separator written as %2F or %5C. URL parsers leave these alone, but
 * some servers decode them and then go up a folder. Real ids may contain a plain %2F.
 */
const HIDDEN_PARENT = /(?:[/\\]|%2f|%5c)(?:\.|%2e){2}(?:[/\\]|%2f|%5c|$)/i;

/**
 * The URL for `path` under the base URL: `http://h/api` + `/scenes/1` is `http://h/api/scenes/1`.
 * The result must stay under the base URL, whatever the path says (`/../admin` goes up, and
 * `/\other-host` is read as `//other-host` by URL parsers), since commands can come from panels
 * and carry the device's login.
 */
export function buildUrl(
  baseUrl: string,
  path: string | undefined,
  query: RequestParams['query'],
): URL {
  const base = parseBaseUrl(baseUrl);
  const prefix = base.pathname.replace(/\/+$/, '');
  const url = path === undefined ? new URL(base.href) : new URL(prefix + path, base.origin);
  const under = url.pathname === prefix || url.pathname.startsWith(`${prefix}/`);
  if (url.origin !== base.origin || !under || HIDDEN_PARENT.test(url.pathname)) {
    throw new DriverError('invalid_params', "The path must stay under the device's base URL");
  }
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, String(value));
  return url;
}

export function buildRequest(baseUrl: string, auth: Auth, params: RequestParams): BuiltRequest {
  const url = buildUrl(baseUrl, params.path, params.query);
  const headers = new Headers();
  if (auth.username !== '' || auth.password !== '') {
    const pair = Buffer.from(`${auth.username}:${auth.password}`).toString('base64');
    headers.set('authorization', `Basic ${pair}`);
  }
  if (auth.token !== '') headers.set('authorization', `Bearer ${auth.token}`);
  if (auth.apiKeyHeader !== '' && auth.apiKey !== '') headers.set(auth.apiKeyHeader, auth.apiKey);

  let body: string | undefined;
  if (params.body !== undefined) {
    if (typeof params.body === 'string') {
      body = params.body;
      headers.set('content-type', 'text/plain; charset=utf-8');
    } else {
      body = JSON.stringify(params.body);
      headers.set('content-type', 'application/json');
    }
  }
  // The command's own headers win, so it can set its own content type.
  try {
    for (const [name, value] of Object.entries(params.headers ?? {})) headers.set(name, value);
  } catch (error) {
    throw new DriverError('invalid_params', `Bad header: ${(error as Error).message}`);
  }

  const method = params.method ?? (body === undefined ? 'GET' : 'POST');
  if ((method === 'GET' || method === 'HEAD') && body !== undefined) {
    throw new DriverError('invalid_params', `A ${method} request can't have a body`);
  }
  return { url, init: { method, headers, ...(body === undefined ? {} : { body }) } };
}

/** The request as a log line, without its query (which may carry a key). */
export function describeRequest(request: BuiltRequest): string {
  return `${request.init.method} ${request.url.pathname}`;
}
