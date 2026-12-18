/**
 * A minimal client for Home Assistant's WebSocket API
 * (https://developers.home-assistant.io/docs/api/websocket).
 *
 * The server sends `auth_required`; the client answers with its access token and gets
 * `auth_ok` or `auth_invalid`. After that every client message carries an `id`, and the server
 * answers with a `result` (or `pong`) carrying the same id. Subscriptions keep their id and
 * deliver `event` messages under it.
 */
import WebSocket from 'ws';

export interface ConnectOptions {
  url: string;
  token: string;
  allowSelfSigned: boolean;
  timeoutMs: number;
  /** Ping when the connection has been quiet this long, and give up if no pong follows. */
  pingIntervalMs: number;
  /** Called once if the connection drops after it was established. */
  onClose: (reason: string) => void;
}

/** Home Assistant refused the access token. */
export class AuthError extends Error {
  override name = 'AuthError';
}

/** A `result` with `success: false`. */
export class HassError extends Error {
  override name = 'HassError';
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export class RequestTimeout extends Error {
  override name = 'RequestTimeout';
}

/** `http://host:8123` becomes `ws://host:8123/api/websocket`. */
export function websocketUrl(url: string): string {
  const parsed = new URL(url.trim());
  if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
  else if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
  if (!parsed.pathname.endsWith('/api/websocket')) {
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/api/websocket`;
  }
  parsed.search = '';
  parsed.hash = '';
  return parsed.href;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

type Message = { type?: string; id?: number; [key: string]: unknown };

export class HassConnection {
  readonly haVersion: string;
  readonly #socket: WebSocket;
  readonly #options: ConnectOptions;
  readonly #pending = new Map<number, Pending>();
  readonly #subscriptions = new Map<number, (event: unknown) => void>();
  #nextId = 1;
  #closed = false;
  #pingTimer: NodeJS.Timeout | undefined;
  #lastMessageAt = Date.now();

  private constructor(socket: WebSocket, options: ConnectOptions, haVersion: string) {
    this.#socket = socket;
    this.#options = options;
    this.haVersion = haVersion;

    socket.on('message', (data) => this.#receive(data));
    socket.on('close', (code, reason) =>
      this.#fail(`Connection closed (${code}${reason.length ? `: ${reason}` : ''})`),
    );
    socket.on('error', (error) => this.#fail(error.message));
    this.#pingTimer = setInterval(() => this.#ping(), Math.max(1_000, options.pingIntervalMs / 2));
  }

  /** Connect and authenticate. Rejects with `AuthError` if the token is refused. */
  static connect(options: ConnectOptions): Promise<HassConnection> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(websocketUrl(options.url), {
        rejectUnauthorized: !options.allowSelfSigned,
        handshakeTimeout: options.timeoutMs,
      });
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.removeAllListeners();
        socket.on('error', () => {});
        socket.terminate();
        reject(error);
      };
      const timer = setTimeout(
        () => fail(new Error('Home Assistant did not finish signing in')),
        options.timeoutMs,
      );

      socket.on('error', (error) => fail(error));
      socket.on('close', () => fail(new Error('Home Assistant closed the connection')));
      socket.on('message', (data) => {
        let message: Message;
        try {
          message = JSON.parse(String(data)) as Message;
        } catch {
          return fail(new Error('Home Assistant sent something that is not JSON'));
        }
        if (message.type === 'auth_required') {
          socket.send(JSON.stringify({ type: 'auth', access_token: options.token }));
        } else if (message.type === 'auth_invalid') {
          fail(new AuthError(String(message.message ?? 'Access token refused')));
        } else if (message.type === 'auth_ok') {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.removeAllListeners();
          resolve(new HassConnection(socket, options, String(message.ha_version ?? 'unknown')));
        }
      });
    });
  }

  /** Send a command and resolve with its `result`. */
  request<T = unknown>(message: Record<string, unknown>): Promise<T> {
    if (this.#closed) return Promise.reject(new Error('Not connected to Home Assistant'));
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new RequestTimeout('Home Assistant did not answer in time'));
      }, this.#options.timeoutMs);
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.#socket.send(JSON.stringify({ ...message, id }));
    });
  }

  /** Subscribe; `onEvent` receives each event's `event` payload. */
  async subscribe(message: Record<string, unknown>, onEvent: (event: unknown) => void) {
    const id = this.#nextId;
    this.#subscriptions.set(id, onEvent);
    try {
      await this.request(message);
    } catch (error) {
      this.#subscriptions.delete(id);
      throw error;
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#cleanup(new Error('Connection closed'));
    this.#socket.removeAllListeners();
    this.#socket.on('error', () => {});
    this.#socket.close();
  }

  #receive(data: WebSocket.RawData): void {
    this.#lastMessageAt = Date.now();
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(data));
    } catch {
      return;
    }
    // Home Assistant may batch several messages into one JSON array.
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      this.#dispatch(message as Message);
    }
  }

  #dispatch(message: Message): void {
    if (typeof message.id !== 'number') return;
    if (message.type === 'event') {
      this.#subscriptions.get(message.id)?.(message.event);
      return;
    }
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    this.#pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.type === 'pong') return pending.resolve(undefined);
    if (message.success === true) return pending.resolve(message.result);
    const error = (message.error ?? {}) as { code?: unknown; message?: unknown };
    pending.reject(
      new HassError(String(error.code ?? 'unknown_error'), String(error.message ?? 'Failed')),
    );
  }

  #ping(): void {
    if (Date.now() - this.#lastMessageAt < this.#options.pingIntervalMs) return;
    this.request({ type: 'ping' }).catch((error: Error) => {
      if (error instanceof RequestTimeout) this.#fail('Home Assistant stopped answering');
    });
  }

  #fail(reason: string): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#cleanup(new Error(reason));
    this.#socket.removeAllListeners();
    this.#socket.on('error', () => {});
    this.#socket.terminate();
    this.#options.onClose(reason);
  }

  #cleanup(error: Error): void {
    clearInterval(this.#pingTimer);
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
    this.#subscriptions.clear();
  }
}
