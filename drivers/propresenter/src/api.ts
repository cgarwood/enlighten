/**
 * HTTP to ProPresenter's API, shared by the driver's parts, and the shape each part has.
 */
import {
  DriverError,
  type DriverAsset,
  type DriverContext,
  type LocalCommand,
  type LocalEntityDefinition,
  type LogLevel,
} from '@enlighten/core';

export class HttpError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    super(`ProPresenter answered HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

export interface Api {
  /** A request; throws `HttpError` for an error status. Answers JSON, text or undefined. */
  request(
    method: 'GET' | 'PUT' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<unknown>;
  /** A GET whose failure only costs that piece of state: `undefined` instead of an error. */
  tryGet(path: string): Promise<unknown>;
  /** A command: errors become `DriverError`s a panel can show. */
  send(method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<void>;
  /** A picture, e.g. a thumbnail. Throws `DriverError('not_found')` when there is none. */
  image(path: string): Promise<DriverAsset>;
}

export function createApi(options: {
  base: () => string;
  timeoutMs: number;
  log: (level: LogLevel, message: string) => void;
}): Api {
  const { base, timeoutMs, log } = options;

  async function request(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(base() + path, {
      method,
      signal: AbortSignal.timeout(timeoutMs),
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = text === '' ? undefined : JSON.parse(text);
    } catch {
      // not JSON: keep the text
    }
    if (!response.ok) throw new HttpError(response.status, parsed);
    return parsed;
  }

  const toDriverError = (error: unknown): DriverError => {
    if (error instanceof DriverError) return error;
    if (error instanceof HttpError) {
      if (error.status === 404) {
        // Also what ProPresenter answers when there is nothing to act on, such as "next"
        // with no audio playlist loaded (seen on ProPresenter 22).
        return new DriverError(
          'invalid_params',
          'ProPresenter found nothing to do that with (is anything loaded?)',
        );
      }
      if (error.status === 400) {
        return new DriverError('invalid_params', 'ProPresenter refused the request');
      }
      return new DriverError('device_error', error.message);
    }
    if ((error as Error).name === 'TimeoutError') {
      return new DriverError('timeout', "ProPresenter didn't answer");
    }
    return new DriverError('unavailable', `Can't reach ProPresenter: ${(error as Error).message}`);
  };

  return {
    request,
    async tryGet(path) {
      try {
        return await request('GET', path);
      } catch (error) {
        log('debug', `GET ${path} failed: ${(error as Error).message}`);
        return undefined;
      }
    },
    async send(method, path, body) {
      try {
        await request(method, path, body);
      } catch (error) {
        throw toDriverError(error);
      }
    },
    async image(path) {
      let response: Response;
      try {
        response = await fetch(base() + path, { signal: AbortSignal.timeout(timeoutMs) });
      } catch (error) {
        throw toDriverError(error);
      }
      if (response.status === 404)
        throw new DriverError('not_found', 'ProPresenter has no such picture');
      if (!response.ok) throw toDriverError(new HttpError(response.status, undefined));
      return {
        contentType: response.headers.get('content-type') ?? 'image/jpeg',
        data: new Uint8Array(await response.arrayBuffer()),
      };
    },
  };
}

/** What each part of the driver gets from the driver: the API and a way to report. */
export interface PartContext {
  api: Api;
  updateState: DriverContext['updateState'];
  log: (level: LogLevel, message: string) => void;
  /** The part's entities changed (a message was added, a stage screen removed...). */
  entitiesChanged: () => void;
}

/** A part of the driver: its entities, the streams it reads and the commands it handles. */
export interface Part {
  /** Streams this part needs, as `POST /v1/status/updates` takes them. */
  readonly streams: readonly string[];
  entities(): LocalEntityDefinition[];
  /** Read the lists this part needs before its entities are declared. */
  load(): Promise<void>;
  /** Re-read what has no stream; called every minute. */
  refresh(): Promise<void>;
  /** Send the state of every entity, once entities are declared. */
  publish(): void;
  /** Handle one update from the stream; returns false if it isn't this part's. */
  apply(url: string, data: unknown): boolean;
  /** Carry out a command, or return undefined if the entity isn't this part's. */
  command(command: LocalCommand): Promise<void> | undefined;
  /** Forget everything, on disconnect. */
  reset(): void;
}
