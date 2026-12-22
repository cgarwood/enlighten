/** Companion's HTTP API: buttons, variables and connections. It has no login. */
import { DriverError } from '@enlighten/core';
import { fetchDevice } from '@enlighten/driver-kit';
import { locationText, type Location, type Variable } from './lists.ts';

export type ButtonAction = 'press' | 'down' | 'up' | 'rotate-left' | 'rotate-right';
export type VariableValue = string | number | boolean | null;

/** A connection as `GET /api/connections` lists it (Companion 4.3 and later). */
export interface Connection {
  id: string;
  label: string;
  moduleId: string;
  enabled: boolean;
  status: { category: string | null; level?: string | null; message?: string | null } | null;
}

/**
 * Companion sends numbers as plain text, so "7" could have been either. Text that is exactly how
 * a number is written becomes one, so that automations can compare it; "007" stays text.
 */
export function readValue(contentType: string, text: string): VariableValue {
  if (contentType.startsWith('application/json')) {
    try {
      const value: unknown = JSON.parse(text);
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
        return value as VariableValue;
      }
    } catch {
      // Not JSON after all: show it as it is. So are objects and lists.
    }
    return text;
  }
  const number = Number(text);
  return text !== '' && Number.isFinite(number) && String(number) === text ? number : text;
}

export class CompanionApi {
  readonly #base: string;
  readonly #timeoutMs: number;

  constructor(address: { host: string; port: number; timeoutMs: number }) {
    this.#base = `http://${address.host}:${address.port}/api`;
    this.#timeoutMs = address.timeoutMs;
  }

  async #request(method: 'GET' | 'POST', path: string) {
    const { response, body } = await fetchDevice(this.#base + path, {
      device: 'Companion',
      timeoutMs: this.#timeoutMs,
      method,
      read: (r) => r.text(),
    });
    if (response.status === 403) {
      throw new DriverError(
        'unavailable',
        'The HTTP API is turned off in Companion’s settings (Protocols)',
      );
    }
    return { status: response.status, type: response.headers.get('content-type') ?? '', body };
  }

  async button(location: Location, action: ButtonAction | `step?step=${number}`): Promise<void> {
    const { page, row, column } = location;
    const { status } = await this.#request('POST', `/location/${page}/${row}/${column}/${action}`);
    if (status === 204) {
      throw new DriverError(
        'invalid_params',
        `There is no button at ${locationText(location)} in Companion`,
      );
    }
    if (status === 400) throw new DriverError('invalid_params', 'The button has no such step');
    if (status >= 400) throw new DriverError('device_error', `Companion answered ${status}`);
  }

  /** A variable's value; undefined if Companion has no such variable (now). */
  async variable({ connection, name }: Variable): Promise<VariableValue | undefined> {
    const path =
      connection === undefined
        ? `/custom-variable/${encodeURIComponent(name)}/value`
        : `/variable/${encodeURIComponent(connection)}/${encodeURIComponent(name)}/value`;
    const { status, type, body } = await this.#request('GET', path);
    if (status === 404) return undefined;
    if (status >= 400) throw new DriverError('device_error', `Companion answered ${status}`);
    return readValue(type, body);
  }

  async setCustomVariable(name: string, value: string): Promise<void> {
    // In the address rather than the body, which can't be empty text.
    const { status } = await this.#request(
      'POST',
      `/custom-variable/${encodeURIComponent(name)}/value?value=${encodeURIComponent(value)}`,
    );
    if (status === 404) {
      throw new DriverError('not_found', `Companion has no custom variable "${name}"`);
    }
    if (status >= 400) throw new DriverError('device_error', `Companion answered ${status}`);
  }

  /** Every connection, or undefined if this Companion is too old to list them. */
  async connections(): Promise<Connection[] | undefined> {
    const { status, body } = await this.#request('GET', '/connections');
    if (status === 404) return undefined;
    if (status >= 400) throw new DriverError('device_error', `Companion answered ${status}`);
    let list: unknown;
    try {
      list = JSON.parse(body);
    } catch {
      list = undefined;
    }
    if (!Array.isArray(list)) {
      throw new DriverError('device_error', 'What is at this address doesn’t look like Companion');
    }
    return (list as Connection[]).filter(
      (c) => typeof c?.id === 'string' && typeof c.label === 'string',
    );
  }

  async restartConnection(id: string): Promise<void> {
    const { status } = await this.#request(
      'POST',
      `/connections/${encodeURIComponent(id)}/restart`,
    );
    if (status === 404) throw new DriverError('not_found', 'Companion no longer has it');
    if (status === 409) {
      throw new DriverError('unavailable', 'The connection is disabled in Companion');
    }
    if (status >= 400) throw new DriverError('device_error', `Companion answered ${status}`);
  }
}
