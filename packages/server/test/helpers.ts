/** Shared pieces for tests that run the real server over HTTP and WebSocket. */
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import type { ServerMessage } from '@enlighten/core';
import { createServer, type EnlightenServer, type ServerOptions } from '../src/app.ts';

export const SETUP_CODE = 'TEST-CODE-2345';
/** Cheap password hashing, so tests that sign in many times stay fast. */
export const FAST_SCRYPT = { N: 2 ** 10, r: 8, p: 1 };

export interface RunningServer {
  server: EnlightenServer;
  base: string;
  wsUrl: string;
}

export async function startServer(options: Partial<ServerOptions> = {}): Promise<RunningServer> {
  const server = await createServer({
    dbPath: ':memory:',
    siteName: 'Example Church',
    roomName: 'Main Auditorium',
    logLevel: 'silent',
    setupCode: SETUP_CODE,
    scryptCost: FAST_SCRYPT,
    ...options,
  });
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = server.app.server.address() as AddressInfo;
  return { server, base: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}/ws` };
}

export interface HttpResult {
  status: number;
  body: unknown;
  headers: Headers;
}

/** A browser-like HTTP client: keeps the cookies the server sets. */
export class Http {
  readonly base: string;
  readonly cookies = new Map<string, string>();

  constructor(base: string) {
    this.base = base;
  }

  get cookieHeader(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  async request(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<HttpResult> {
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(this.cookies.size ? { cookie: this.cookieHeader } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(';');
      const [name, value = ''] = pair!.trim().split('=');
      const expired =
        value === '' || attributes.some((a) => /^\s*(max-age=0|expires=thu, 01 jan 1970)/i.test(a));
      if (expired) this.cookies.delete(name!);
      else this.cookies.set(name!, value);
    }
    const text = await response.text();
    return {
      status: response.status,
      body: text ? (JSON.parse(text) as unknown) : undefined,
      headers: response.headers,
    };
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body?: unknown) => this.request('POST', path, body);
  put = (path: string, body?: unknown) => this.request('PUT', path, body);
  delete = (path: string) => this.request('DELETE', path);
}

/** Create the first admin with the setup code; `http` is then signed in as them. */
export async function setUpAdmin(http: Http, username = 'admin', password = 'admin-password') {
  const result = await http.post('/api/auth/setup', {
    setupCode: SETUP_CODE,
    username,
    password,
  });
  if (result.status !== 201) throw new Error(`setup failed: ${JSON.stringify(result.body)}`);
  return result;
}

/** A WebSocket client that records messages and can wait for a matching one. */
export class TestClient {
  readonly messages: ServerMessage[] = [];
  /** Resolves with the close code and reason when the server closes the connection. */
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly #socket: WebSocket;
  #waiters: { match: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    this.closed = new Promise((resolve) => {
      socket.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
    });
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString()) as ServerMessage;
      this.messages.push(message);
      this.#waiters = this.#waiters.filter((w) => {
        if (!w.match(message)) return true;
        w.resolve(message);
        return false;
      });
    });
  }

  /** Connect, sending the cookies of `http` (if given) as a browser would. */
  static async connect(
    url: string,
    options: { http?: Http; origin?: string } = {},
  ): Promise<TestClient> {
    const socket = new WebSocket(url, {
      headers: options.http?.cookies.size ? { cookie: options.http.cookieHeader } : {},
      ...(options.origin ? { origin: options.origin } : {}),
    });
    const client = new TestClient(socket);
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
      socket.once('unexpected-response', (request, response) => {
        // With this listener, ws leaves closing the refused request to us.
        request.destroy();
        reject(new Error(`WebSocket upgrade refused: ${response.statusCode}`));
      });
    });
    return client;
  }

  send(message: unknown): void {
    this.#socket.send(JSON.stringify(message));
  }

  /** Resolve with the first message (already received or future) that matches. */
  waitFor<T extends ServerMessage>(
    match: (m: ServerMessage) => m is T,
    timeoutMs?: number,
  ): Promise<T>;
  waitFor(match: (m: ServerMessage) => boolean, timeoutMs?: number): Promise<ServerMessage>;
  waitFor(match: (m: ServerMessage) => boolean, timeoutMs = 5_000): Promise<ServerMessage> {
    const existing = this.messages.find(match);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for message')), timeoutMs);
      this.#waiters.push({
        match,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  }

  /** Forget messages received so far, so later waits only see new ones. */
  clear(): void {
    this.messages.length = 0;
  }

  close(): void {
    this.#socket.close();
  }
}

type Msg<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;
export const is =
  <T extends ServerMessage['type']>(type: T, extra: (m: Msg<T>) => boolean = () => true) =>
  (m: ServerMessage): m is Msg<T> =>
    m.type === type && extra(m as Msg<T>);
