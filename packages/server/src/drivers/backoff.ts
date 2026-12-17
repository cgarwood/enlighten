export interface BackoffOptions {
  initialMs?: number;
  maxMs?: number;
  /** Fraction of random spread around each delay, so many devices don't retry in lockstep. */
  jitter?: number;
  random?: () => number;
}

/** Exponential backoff: 1 s, 2 s, 4 s … capped at 30 s by default, with ±20% jitter. */
export class Backoff {
  readonly #initialMs: number;
  readonly #maxMs: number;
  readonly #jitter: number;
  readonly #random: () => number;
  #attempt = 0;

  constructor(options: BackoffOptions = {}) {
    this.#initialMs = options.initialMs ?? 1_000;
    this.#maxMs = options.maxMs ?? 30_000;
    this.#jitter = options.jitter ?? 0.2;
    this.#random = options.random ?? Math.random;
  }

  /** The delay before the next attempt. Each call doubles the following one. */
  next(): number {
    const base = Math.min(this.#maxMs, this.#initialMs * 2 ** this.#attempt);
    this.#attempt += 1;
    const spread = base * this.#jitter * (this.#random() * 2 - 1);
    return Math.max(0, Math.round(base + spread));
  }

  reset(): void {
    this.#attempt = 0;
  }
}
