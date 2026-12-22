/**
 * Gen2 and later (Plus, Pro, Gen3, Gen4): JSON-RPC over a WebSocket at `ws://<host>/rpc`. The
 * device pushes `NotifyStatus` with whatever changed once it has had one request that names
 * its sender (`src`). See https://shelly-api-docs.shelly.cloud/gen2/General/RPCProtocol and
 * …/Authentication.
 *
 * Written here rather than taken from npm because the maintained clients (`shellies-ds9` and
 * its forks) are GPL-3.0, which an Apache-2.0 project can't bundle.
 */
import { createHash, randomInt } from 'node:crypto';
import { DriverError } from '@enlighten/core';
import { messageOf } from '@enlighten/driver-kit';
import WebSocket from 'ws';
import { AuthError, type Address, type ClientEvents, type ShellyClient } from './client.ts';
import { gen2Snapshot, isObject, mergeStatus, type Json } from './snapshot.ts';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export interface Challenge {
  realm: string;
  /** A string from firmware 2.0 on, a number before. */
  nonce: string | number;
  /** Only before firmware 2.0. */
  nc?: number;
}

/** The challenge is JSON inside the 401 error's message. */
export function parseChallenge(message: unknown): Challenge | undefined {
  try {
    const value: unknown = JSON.parse(String(message));
    if (!isObject(value) || typeof value.realm !== 'string') return undefined;
    const { realm, nonce, nc } = value;
    if (typeof nonce !== 'string' && typeof nonce !== 'number') return undefined;
    return { realm, nonce, ...(typeof nc === 'number' ? { nc } : {}) };
  } catch {
    return undefined;
  }
}

/** The `auth` object for the `count`th request (from 1) that uses this challenge. */
export function signRequest(
  challenge: Challenge,
  password: string,
  count: number,
  cnonce = randomInt(1, 2 ** 31),
): Json {
  const { realm, nonce } = challenge;
  // Firmware 2.0 wants a new, higher nc each time, as 8 hex digits. Older firmware gives the nc
  // to use along with its numeric nonce, and takes the same one again.
  const nc = typeof nonce === 'string' ? count.toString(16).padStart(8, '0') : (challenge.nc ?? 1);
  const ha1 = sha256(`admin:${realm}:${password}`);
  const ha2 = sha256('dummy_method:dummy_uri');
  return {
    realm,
    username: 'admin',
    nonce,
    cnonce,
    nc,
    response: sha256(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`),
    algorithm: 'SHA-256',
  };
}

interface Reply {
  result?: unknown;
  error?: Json;
}

interface Pending {
  /** Runs as the message arrives, so a notification right behind it can't get in first. */
  resolve: (reply: Reply) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export interface Gen2Options {
  /**
   * How often to re-read the whole status. It proves the device is still there (one that lost
   * power doesn't close the connection) and corrects anything missed.
   */
  refreshMs: number;
}

export class Gen2Client implements ShellyClient {
  readonly #address: Address;
  readonly #events: ClientEvents;
  readonly #options: Gen2Options;
  readonly #source = `enlighten-${randomInt(2 ** 40).toString(36)}`;
  readonly #pending = new Map<number, Pending>();
  #socket: WebSocket | undefined;
  #nextId = 1;
  #challenge: Challenge | undefined;
  #signed = 0;
  #config: Json = {};
  #status: Json | undefined;
  #connected = false;
  #closed = false;
  #refreshTimer: NodeJS.Timeout | undefined;
  #reloadTimer: NodeJS.Timeout | undefined;

  constructor(address: Address, events: ClientEvents, options: Gen2Options) {
    this.#address = address;
    this.#events = events;
    this.#options = options;
  }

  async connect(): Promise<void> {
    await this.#open();
    await this.#load();
    if (this.#closed) throw new DriverError('unavailable', 'The connection was closed');
    this.#connected = true;
    this.#report();
    this.#scheduleRefresh();
  }

  async setRelay(id: number, to: 'on' | 'off' | 'toggle'): Promise<void> {
    if (to === 'toggle') await this.#call('Switch.Toggle', { id });
    else await this.#call('Switch.Set', { id, on: to === 'on' });
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#refreshTimer);
    clearTimeout(this.#reloadTimer);
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new DriverError('unavailable', 'The connection to the Shelly closed'));
    }
    this.#pending.clear();
    const socket = this.#socket;
    if (!socket) return;
    socket.removeAllListeners();
    socket.on('error', () => {}); // terminating a socket that is still opening emits one
    if (socket.readyState === WebSocket.OPEN) socket.close();
    // Don't wait for a device that may be gone to finish the closing handshake.
    setTimeout(() => socket.terminate(), 500).unref();
  }

  #open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://${this.#address.host}/rpc`, {
        handshakeTimeout: this.#address.timeoutMs,
        perMessageDeflate: false,
      });
      this.#socket = socket;
      socket.on('open', resolve);
      socket.on('message', (data) => this.#receive(String(data)));
      const failed = (reason: string) => {
        reject(new DriverError('unavailable', `Can’t connect to the Shelly: ${reason}`));
        this.#lost(reason);
      };
      socket.on('error', (error) => failed(error.message));
      socket.on('close', () => failed('The Shelly closed the connection'));
    });
  }

  #lost(reason: string): void {
    if (this.#closed) return;
    const wasConnected = this.#connected;
    this.close();
    if (wasConnected) this.#events.lost(reason);
  }

  async #load(): Promise<void> {
    await this.#call('Shelly.GetConfig', undefined, (config) => (this.#config = config));
    await this.#readStatus();
  }

  #readStatus(): Promise<void> {
    return this.#call('Shelly.GetStatus', undefined, (status) => {
      this.#status = status;
      this.#report();
    });
  }

  #report(): void {
    if (this.#connected && this.#status) {
      this.#events.snapshot(gen2Snapshot(this.#config, this.#status));
    }
  }

  #scheduleRefresh(): void {
    if (this.#closed) return;
    this.#refreshTimer = setTimeout(() => void this.#refresh(), this.#options.refreshMs);
  }

  async #refresh(): Promise<void> {
    try {
      // A single lost answer isn't worth disconnecting for.
      await this.#readStatus().catch(() => this.#readStatus());
      this.#scheduleRefresh();
    } catch (error) {
      this.#lost(`The Shelly stopped answering (${messageOf(error)})`);
    }
  }

  /** Call a method, signing in if the device asks. `use` gets the result as it arrives. */
  async #call(method: string, params?: Json, use?: (result: Json) => void): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const { error } = await this.#send(method, params, use);
      if (!error) return;
      if (error.code !== 401) {
        throw new DriverError(
          'device_error',
          `The Shelly refused: ${String(error.message ?? error.code)}`,
        );
      }
      // The first refusal brings the challenge to answer, or a new one if the last expired.
      const challenge = parseChallenge(error.message);
      if (this.#address.password === '' || !challenge || attempt > 1) {
        throw new AuthError(this.#address.password !== '');
      }
      this.#challenge = challenge;
      this.#signed = 0;
    }
  }

  #send(method: string, params?: Json, use?: (result: Json) => void): Promise<Reply> {
    const socket = this.#socket;
    if (this.#closed || socket?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new DriverError('unavailable', 'Not connected to the Shelly'));
    }
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new DriverError('timeout', 'The Shelly didn’t answer'));
      }, this.#address.timeoutMs);
      this.#pending.set(id, {
        resolve: (reply) => {
          if (use && isObject(reply.result)) use(reply.result);
          resolve(reply);
        },
        reject,
        timer,
      });
      socket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          src: this.#source,
          method,
          ...(params ? { params } : {}),
          ...(this.#challenge
            ? { auth: signRequest(this.#challenge, this.#address.password, ++this.#signed) }
            : {}),
        }),
      );
    });
  }

  #receive(data: string): void {
    let message: unknown;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (!isObject(message)) return;

    if (typeof message.id === 'number' && message.method === undefined) {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      pending.resolve({
        result: message.result,
        ...(isObject(message.error) ? { error: message.error } : {}),
      });
      return;
    }

    const params = message.params;
    if (!isObject(params)) return;
    if (message.method === 'NotifyStatus') {
      // Before the first full status there is nothing to lay it over, and that will include it.
      if (!this.#status) return;
      this.#status = mergeStatus(this.#status, params);
      this.#report();
    } else if (message.method === 'NotifyEvent' && Array.isArray(params.events)) {
      if (params.events.some((event) => isObject(event) && event.event === 'config_changed')) {
        this.#reloadSoon();
      }
    }
  }

  /** Someone renamed an output or changed the profile. Changes often come several at once. */
  #reloadSoon(): void {
    if (this.#closed) return;
    clearTimeout(this.#reloadTimer);
    this.#reloadTimer = setTimeout(() => {
      this.#load().catch((error: unknown) =>
        this.#events.debug(`Couldn’t re-read the settings: ${messageOf(error)}`),
      );
    }, 300);
  }
}
