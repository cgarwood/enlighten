/**
 * Signing in to Spotify: the Authorization Code flow with PKCE, which needs no client secret.
 * https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow
 *
 * Spotify sends the browser back to the redirect URI, which must be HTTPS or a loopback IP
 * literal (`http://127.0.0.1:PORT/...`; "localhost" is refused) and registered on the app exactly.
 */
import { createHash, randomBytes } from 'node:crypto';
import { DriverError } from '@enlighten/core';

/** What the driver reads and controls. */
export const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'playlist-read-private',
  'playlist-read-collaborative',
];

/** A random code verifier, 64 characters of the allowed alphabet. */
export function codeVerifier(): string {
  return randomBytes(48).toString('base64url');
}

/** The S256 challenge for a verifier. */
export function codeChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export function authorizeUrl(
  accountsUrl: string,
  options: { clientId: string; redirectUri: string; state: string; challenge: string },
): string {
  const url = new URL('/authorize', accountsUrl);
  url.search = new URLSearchParams({
    client_id: options.clientId,
    response_type: 'code',
    redirect_uri: options.redirectUri,
    state: options.state,
    scope: SCOPES.join(' '),
    code_challenge_method: 'S256',
    code_challenge: options.challenge,
  }).toString();
  return url.toString();
}

/**
 * The code from the address Spotify sent the browser back to, checking it is the sign-in that
 * was started. Throws with Spotify's reason when the person said no.
 */
export function codeFromRedirect(url: string, state: string): string {
  let params: URLSearchParams;
  try {
    params = new URL(url).searchParams;
  } catch {
    throw new DriverError('invalid_params', 'That isn’t a web address');
  }
  if (params.get('state') !== state) {
    throw new DriverError('invalid_params', 'That address is from another sign-in. Start again.');
  }
  const error = params.get('error');
  if (error) {
    throw new DriverError(
      'invalid_params',
      error === 'access_denied'
        ? 'Spotify access was not allowed. Start again and press Agree.'
        : `Spotify refused the sign-in: ${error}`,
    );
  }
  const code = params.get('code');
  if (!code) throw new DriverError('invalid_params', 'That address has no sign-in code');
  return code;
}

export interface Tokens {
  accessToken: string;
  /** Epoch ms when the access token stops working. */
  expiresAt: number;
  /** Present when Spotify gives a new one, which replaces the old. */
  refreshToken?: string;
}

/** Spotify said the sign-in is no longer valid: the person has to sign in again. */
export class SignedOutError extends Error {}

/** Exchange a code, or a refresh token, at Spotify's token endpoint. */
export async function requestTokens(
  accountsUrl: string,
  body: Record<string, string>,
  options: { timeoutMs: number; now?: () => number },
): Promise<Tokens> {
  const now = options.now ?? Date.now;
  let response: Response;
  try {
    response = await fetch(new URL('/api/token', accountsUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch (error) {
    throw new OfflineError(error);
  }
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    // `invalid_grant`: the code or refresh token was used, revoked or expired.
    if (data.error === 'invalid_grant' || data.error === 'invalid_client') {
      throw new SignedOutError(
        typeof data.error_description === 'string' ? data.error_description : String(data.error),
      );
    }
    throw new DriverError(
      'device_error',
      `Spotify refused the sign-in (${response.status}${typeof data.error === 'string' ? `: ${data.error}` : ''})`,
    );
  }
  if (typeof data.access_token !== 'string') {
    throw new DriverError('device_error', 'Spotify sent no access token');
  }
  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600;
  return {
    accessToken: data.access_token,
    expiresAt: now() + expiresIn * 1000,
    ...(typeof data.refresh_token === 'string' && data.refresh_token !== ''
      ? { refreshToken: data.refresh_token }
      : {}),
  };
}

/** Spotify couldn't be reached at all. */
export class OfflineError extends Error {
  constructor(cause: unknown) {
    super('Can’t reach Spotify', { cause });
  }
}
