/**
 * A small client for the parts of the Spotify Web API the driver uses, over `fetch`. It keeps
 * the access token fresh (refreshing a minute before it expires, and once more on a 401),
 * passes a rotated refresh token on, and stops sending for as long as a 429's Retry-After says.
 */
import { OfflineError, requestTokens, SignedOutError, type Tokens } from './auth.ts';

export interface ApiOptions {
  accountsUrl: string;
  apiUrl: string;
  timeoutMs: number;
  now?: () => number;
}

/** Refresh the access token this long before Spotify says it expires. */
const REFRESH_EARLY_MS = 60_000;
/** When a 429 gives no Retry-After. */
const DEFAULT_RETRY_AFTER_S = 5;

/** Spotify asked the driver to slow down. */
export class RateLimitedError extends Error {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super(`Spotify asked to wait ${Math.ceil(retryAfterMs / 1000)} s`);
    this.retryAfterMs = retryAfterMs;
  }
}

/** An error answer from the Web API, with Spotify's `reason` when it gives one. */
export class SpotifyError extends Error {
  readonly status: number;
  readonly reason: string | undefined;
  constructor(status: number, message: string, reason?: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
}

export class SpotifyApi {
  readonly #options: ApiOptions;
  readonly #now: () => number;
  #clientId = '';
  #refreshToken = '';
  #tokens: Tokens | undefined;
  #refreshing: Promise<Tokens> | undefined;
  #blockedUntil = 0;
  /** Called with each new refresh token Spotify hands out, to be saved. */
  onRefreshToken: (token: string) => void = () => {};

  constructor(options: ApiOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  get signedIn(): boolean {
    return this.#refreshToken !== '';
  }

  setCredentials(clientId: string, refreshToken: string): void {
    if (clientId !== this.#clientId || refreshToken !== this.#refreshToken)
      this.#tokens = undefined;
    this.#clientId = clientId;
    this.#refreshToken = refreshToken;
  }

  /** Use tokens from finishing a sign-in. */
  useTokens(tokens: Tokens): void {
    this.#tokens = tokens;
    if (tokens.refreshToken) this.#refreshToken = tokens.refreshToken;
  }

  /** Forget the sign-in, e.g. when Spotify revoked it. */
  signOut(): void {
    this.#refreshToken = '';
    this.#tokens = undefined;
  }

  /** How long until requests may be sent again after a 429, in ms; 0 if they may now. */
  get waitMs(): number {
    return Math.max(0, this.#blockedUntil - this.#now());
  }

  async request(method: string, path: string, options: RequestOptions = {}): Promise<unknown> {
    if (this.waitMs > 0) throw new RateLimitedError(this.waitMs);
    let response = await this.#send(method, path, options, await this.#accessToken());
    if (response.status === 401) {
      // Revoked or expired early: refresh once and try again.
      this.#tokens = undefined;
      response = await this.#send(method, path, options, await this.#accessToken());
      if (response.status === 401)
        throw new SignedOutError('Spotify no longer accepts the sign-in');
    }
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      const waitMs =
        (Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_RETRY_AFTER_S) * 1000;
      this.#blockedUntil = this.#now() + waitMs;
      throw new RateLimitedError(waitMs);
    }
    const text = await response.text().catch(() => '');
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = undefined;
    }
    if (!response.ok) {
      const error = (data as { error?: { message?: unknown; reason?: unknown } } | undefined)
        ?.error;
      throw new SpotifyError(
        response.status,
        typeof error?.message === 'string' ? error.message : `Spotify answered ${response.status}`,
        typeof error?.reason === 'string' ? error.reason : undefined,
      );
    }
    return data;
  }

  async #send(
    method: string,
    path: string,
    { query, body }: RequestOptions,
    token: string,
  ): Promise<Response> {
    const url = new URL(path.replace(/^\//, ''), this.#options.apiUrl.replace(/\/?$/, '/'));
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    try {
      return await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#options.timeoutMs),
      });
    } catch (error) {
      throw new OfflineError(error);
    }
  }

  async #accessToken(): Promise<string> {
    const tokens = this.#tokens;
    if (tokens && tokens.expiresAt - REFRESH_EARLY_MS > this.#now()) return tokens.accessToken;
    if (!this.#refreshToken) throw new SignedOutError('Not signed in to Spotify');
    // One refresh at a time: a rotated refresh token works only once.
    this.#refreshing ??= this.#refresh().finally(() => (this.#refreshing = undefined));
    return (await this.#refreshing).accessToken;
  }

  async #refresh(): Promise<Tokens> {
    const used = this.#refreshToken;
    const tokens = await requestTokens(
      this.#options.accountsUrl,
      { grant_type: 'refresh_token', refresh_token: used, client_id: this.#clientId },
      { timeoutMs: this.#options.timeoutMs, now: this.#now },
    );
    this.#tokens = tokens;
    if (tokens.refreshToken && tokens.refreshToken !== used) {
      this.#refreshToken = tokens.refreshToken;
      this.onRefreshToken(tokens.refreshToken);
    }
    return tokens;
  }
}
