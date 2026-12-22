/** What the driver needs from a connection to a Shelly, whatever its generation. */
import { DriverError } from '@enlighten/core';
import { isObject, type Json, type Snapshot } from './snapshot.ts';

export interface Address {
  /** `host:port`. */
  host: string;
  username: string;
  password: string;
  timeoutMs: number;
}

export interface ClientEvents {
  /** The confirmed state, whenever something may have changed. */
  snapshot(snapshot: Snapshot): void;
  /** The connection failed after `connect` resolved. Called once. */
  lost(reason: string): void;
  debug(message: string): void;
}

export interface ShellyClient {
  /** Connect, sign in and report the first snapshot. */
  connect(): Promise<void>;
  /** Resolves when the device has accepted the change. */
  setRelay(id: number, to: 'on' | 'off' | 'toggle'): Promise<void>;
  close(): void;
}

/** The device wants a password, or refused the one it was given. */
export class AuthError extends DriverError {
  constructor(hadPassword: boolean) {
    super(
      'device_error',
      hadPassword ? 'The Shelly refused the password' : 'The Shelly needs a password',
    );
  }
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** GET a JSON object over HTTP. */
export async function getJson(address: Address, path: string, signIn = false): Promise<Json> {
  const headers: Record<string, string> = {};
  if (signIn && address.password !== '') {
    const login = Buffer.from(`${address.username}:${address.password}`).toString('base64');
    headers.Authorization = `Basic ${login}`;
  }
  let status: number;
  let body: string;
  try {
    const response = await fetch(`http://${address.host}${path}`, {
      headers,
      signal: AbortSignal.timeout(address.timeoutMs),
    });
    status = response.status;
    body = await response.text();
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new DriverError('timeout', 'The Shelly didn’t answer');
    }
    const cause = error instanceof Error && error.cause ? `: ${messageOf(error.cause)}` : '';
    throw new DriverError('unavailable', `Can’t reach the Shelly${cause}`);
  }
  if (status === 401) throw new AuthError(address.password !== '');
  if (status !== 200) {
    throw new DriverError('device_error', `The Shelly answered ${status}: ${body.slice(0, 200)}`);
  }
  try {
    const json: unknown = JSON.parse(body);
    if (isObject(json)) return json;
  } catch {
    // Reported below.
  }
  throw new DriverError('device_error', 'The answer wasn’t what a Shelly sends');
}
