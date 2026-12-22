/**
 * Counts events per key (usually a client IP) in a fixed window, to slow down password
 * guessing and pairing spam. In memory: a restart resets it, which is acceptable for a server
 * on a local network.
 */
export class RateLimiter {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #now: () => number;
  readonly #counts = new Map<string, { count: number; resetAt: number }>();

  constructor(options: { limit: number; windowMs: number; now?: () => number }) {
    this.#limit = options.limit;
    this.#windowMs = options.windowMs;
    this.#now = options.now ?? Date.now;
  }

  /** Whether `key` has used up its allowance; if so, how many seconds until it resets. */
  blocked(key: string): number | undefined {
    const entry = this.#entry(key);
    return entry && entry.count >= this.#limit
      ? Math.ceil((entry.resetAt - this.#now()) / 1000)
      : undefined;
  }

  /** Count one event for `key`. */
  hit(key: string): void {
    const now = this.#now();
    const entry = this.#entry(key);
    if (entry) entry.count++;
    else this.#counts.set(key, { count: 1, resetAt: now + this.#windowMs });
    if (this.#counts.size > 10_000) this.#prune();
  }

  /** Take back one counted event, e.g. an attempt that turned out to be a correct password. */
  refund(key: string): void {
    const entry = this.#entry(key);
    if (entry && entry.count > 0) entry.count--;
  }

  reset(key: string): void {
    this.#counts.delete(key);
  }

  #entry(key: string) {
    const entry = this.#counts.get(key);
    if (entry && entry.resetAt <= this.#now()) {
      this.#counts.delete(key);
      return undefined;
    }
    return entry;
  }

  #prune(): void {
    const now = this.#now();
    for (const [key, entry] of this.#counts) if (entry.resetAt <= now) this.#counts.delete(key);
  }
}
