/**
 * Adopting a wall panel:
 *
 * 1. A tablet that isn't signed in asks to pair. It gets a short code to show on screen, and a
 *    secret (in a cookie) that identifies its request.
 * 2. An admin types the code into the admin UI and names the panel. The panel is created then.
 * 3. The tablet, polling with its secret, collects the panel's token once, and is a panel from
 *    then on.
 *
 * The admin has to read the code off the tablet, so a request from anywhere else on the
 * network can't be adopted by mistake. Requests live in memory and expire after 10 minutes;
 * a tablet whose request expired simply asks again.
 */
import type { PairingStatus, PendingPairing } from '@enlighten/core';
import { AuthError, type AuthStore, type PanelRecord } from './auth-store.ts';
import { codesMatch, hashToken, newCode, newToken } from './secrets.ts';

export const PAIRING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 20;
const MAX_PENDING_PER_IP = 3;

interface Pairing {
  code: string;
  ip: string;
  userAgent: string;
  createdAt: number;
  expiresAt: number;
  /** Set once an admin has adopted it, until the tablet collects the token. */
  adopted?: { panel: PanelRecord; token: string };
}

export type PollResult =
  | Exclude<PairingStatus, { status: 'adopted' }>
  | { status: 'adopted'; panel: PanelRecord; token: string };

export class PairingManager {
  readonly #auth: AuthStore;
  readonly #now: () => number;
  /** Keyed by the hash of each request's secret. */
  readonly #pairings = new Map<string, Pairing>();

  constructor(options: { auth: AuthStore; now?: () => number }) {
    this.#auth = options.auth;
    this.#now = options.now ?? Date.now;
  }

  /** Start a pairing request; the secret goes to the tablet only. */
  start(client: { ip: string; userAgent: string }): {
    secret: string;
    code: string;
    expiresAt: number;
  } {
    this.#prune();
    const waiting = [...this.#pairings.values()].filter((p) => !p.adopted);
    if (waiting.length >= MAX_PENDING) {
      throw new AuthError(429, 'Too many tablets are waiting to pair. Try again later.');
    }
    if (waiting.filter((p) => p.ip === client.ip).length >= MAX_PENDING_PER_IP) {
      throw new AuthError(429, 'This device already has pairing requests waiting.');
    }

    let code = newCode(2);
    while (waiting.some((p) => codesMatch(p.code, code))) code = newCode(2);
    const now = this.#now();
    const secret = newToken();
    this.#pairings.set(hashToken(secret), {
      code,
      ip: client.ip,
      userAgent: client.userAgent.slice(0, 300),
      createdAt: now,
      expiresAt: now + PAIRING_TTL_MS,
    });
    return { secret, code, expiresAt: now + PAIRING_TTL_MS };
  }

  /** What a waiting tablet sees. Returns the panel token once, then forgets the request. */
  poll(secret: string): PollResult {
    this.#prune();
    const key = hashToken(secret);
    const pairing = this.#pairings.get(key);
    if (!pairing) return { status: 'expired' };
    if (!pairing.adopted) {
      return { status: 'pending', code: pairing.code, expiresAt: pairing.expiresAt };
    }
    this.#pairings.delete(key);
    return { status: 'adopted', ...pairing.adopted };
  }

  /** Adopt the tablet showing `code`. */
  adopt(code: string, name: string, adoptedBy: string): PanelRecord {
    this.#prune();
    const pairing = [...this.#pairings.values()].find(
      (p) => !p.adopted && codesMatch(p.code, code),
    );
    if (!pairing) {
      throw new AuthError(404, 'No tablet is showing that code', {
        code: 'Check the code on the tablet. Codes expire after 10 minutes.',
      });
    }
    const adopted = this.#auth.createPanel(name, adoptedBy);
    pairing.adopted = adopted;
    // Give the tablet time to collect its token even if the code was about to expire.
    pairing.expiresAt = this.#now() + PAIRING_TTL_MS;
    return adopted.panel;
  }

  /** Tablets waiting to be adopted, without their codes. */
  pending(): PendingPairing[] {
    this.#prune();
    return [...this.#pairings.values()]
      .filter((p) => !p.adopted)
      .map(({ ip, userAgent, createdAt, expiresAt }) => ({ ip, userAgent, createdAt, expiresAt }));
  }

  #prune(): void {
    const now = this.#now();
    for (const [key, pairing] of this.#pairings) {
      if (pairing.expiresAt <= now) this.#pairings.delete(key);
    }
  }
}
