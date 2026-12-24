/**
 * Signing a device in to an online account in the admin's browser (OAuth), for drivers whose
 * manifest has `signIn` (Spotify).
 *
 * The admin starts it in Admin › Devices; the server makes a one-time `state` and asks the
 * driver for the account's sign-in page. The account's site sends the browser back to a
 * loopback address on this server (Spotify accepts no other plain-HTTP address), where the
 * callback route finishes it. When the admin's browser is on another computer, that page can't
 * load; the admin pastes its address instead, and it finishes the same way. The `state` says
 * which device it was for and works once, for ten minutes.
 */
import { randomBytes } from 'node:crypto';
import type { CommandError, SignInFinish, SignInStart } from '@enlighten/core';

export const SIGN_IN_CALLBACK_PATH = '/api/sign-in/callback';

/** How long a sign-in may take, from opening the page to coming back. */
const SIGN_IN_TTL_MS = 10 * 60_000;
/** At most this many sign-ins waiting at once; the oldest is dropped. */
const MAX_PENDING = 20;

export interface SignInTarget {
  beginSignIn(deviceId: string, start: SignInStart): Promise<SignInReply>;
  finishSignIn(deviceId: string, finish: SignInFinish): Promise<SignInReply>;
}

export type SignInReply = { ok: true; url?: string } | { ok: false; error: CommandError };

interface Pending {
  deviceId: string;
  redirectUri: string;
  expires: number;
}

export class SignInFlows {
  readonly #target: SignInTarget;
  readonly #now: () => number;
  readonly #pending = new Map<string, Pending>();

  constructor(target: SignInTarget, now: () => number = Date.now) {
    this.#target = target;
    this.#now = now;
  }

  /** The address the account's site sends the browser back to, for a server on `port`. */
  static redirectUri(port: number): string {
    return `http://127.0.0.1:${port}${SIGN_IN_CALLBACK_PATH}`;
  }

  async begin(deviceId: string, redirectUri: string): Promise<SignInReply> {
    this.#prune();
    const state = randomBytes(24).toString('base64url');
    const reply = await this.#target.beginSignIn(deviceId, { redirectUri, state });
    if (!reply.ok) return reply;
    if (!reply.url || !/^https:\/\//.test(reply.url)) {
      return { ok: false, error: { code: 'device_error', message: 'The driver gave no page' } };
    }
    if (this.#pending.size >= MAX_PENDING) {
      this.#pending.delete(this.#pending.keys().next().value!);
    }
    this.#pending.set(state, { deviceId, redirectUri, expires: this.#now() + SIGN_IN_TTL_MS });
    return { ok: true, url: reply.url };
  }

  /**
   * Finish from the address the browser came back to. With `deviceId`, refuse an address meant
   * for another device (the paste box is on one device's form).
   */
  async finish(url: string, deviceId?: string): Promise<SignInReply & { deviceId?: string }> {
    this.#prune();
    let state: string | null;
    try {
      state = new URL(url).searchParams.get('state');
    } catch {
      return refuse('That isn’t a web address. Copy the whole address from the browser’s bar.');
    }
    const pending = state === null ? undefined : this.#pending.get(state);
    if (!state || !pending) {
      return refuse('That sign-in has expired or was already used. Start again.');
    }
    if (deviceId !== undefined && pending.deviceId !== deviceId) {
      return refuse('That address is for signing in another device.');
    }
    this.#pending.delete(state);
    const reply = await this.#target.finishSignIn(pending.deviceId, {
      url,
      state,
      redirectUri: pending.redirectUri,
    });
    return { ...reply, deviceId: pending.deviceId };
  }

  #prune(): void {
    const now = this.#now();
    for (const [state, pending] of this.#pending) {
      if (pending.expires <= now) this.#pending.delete(state);
    }
  }
}

function refuse(message: string): SignInReply {
  return { ok: false, error: { code: 'invalid_params', message } };
}

/** The small page the browser lands on after signing in on the server's own computer. */
export function signInPage(ok: boolean, message: string): string {
  const escaped = message.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Enlighten</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font:16px system-ui,sans-serif;background:#0b0d10;color:#e8eaed;display:grid;place-items:center;min-height:90vh;margin:0}
main{max-width:30rem;padding:2rem}h1{font-size:1.4rem;color:${ok ? '#4ade80' : '#f87171'}}</style>
</head><body><main><h1>${ok ? 'Signed in' : 'Not signed in'}</h1><p>${escaped}</p></main></body></html>`;
}
