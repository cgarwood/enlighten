/**
 * HTTP / REST driver: sends requests to one device or service with a web API, as Home
 * Assistant's `rest_command` does. The device's settings hold where it is and how to log in;
 * what to send is written where it is used, in an automation or on a button:
 *
 *     - action: http.request
 *       target: { entity: projector }
 *       data: { method: POST, path: /api/power, body: { on: true } }
 *
 * A request resolves when the device answers with a success status (2xx or 3xx; redirects are
 * not followed, so a request can't be sent on to another host) and fails with the status
 * otherwise. The "Last response" entity shows the latest outcome.
 */
import {
  DriverError,
  defineDriver,
  type DeviceConfig,
  type DeviceSecrets,
  type DriverContext,
  type DriverInstance,
  type LocalCommand,
} from '@enlighten/core';
import { messageOf, reasonOf } from '@enlighten/driver-kit';
import { manifest } from './manifest.ts';
import { buildRequest, describeRequest, parseBaseUrl, type Auth } from './request.ts';

export { manifest };

const HEALTH_INTERVAL_MS = 30_000;

interface Settings {
  baseUrl: string;
  auth: Auth;
  timeoutMs: number;
  healthPath: string;
}

function settingsOf(config: DeviceConfig, secrets: DeviceSecrets): Settings {
  return {
    baseUrl: String(config.baseUrl ?? ''),
    auth: {
      username: String(config.username ?? ''),
      password: secrets.password ?? '',
      token: secrets.token ?? '',
      apiKeyHeader: String(config.apiKeyHeader ?? ''),
      apiKey: secrets.apiKey ?? '',
    },
    timeoutMs: Number(config.timeout ?? 4) * 1000,
    healthPath: String(config.healthPath ?? ''),
  };
}

export interface HttpDriverOptions {
  healthIntervalMs?: number;
}

export function createHttpDriver(
  ctx: DriverContext,
  options: HttpDriverOptions = {},
): DriverInstance {
  let settings: Settings | undefined;
  let healthTimer: NodeJS.Timeout | undefined;
  /** Aborts requests in flight when the driver is destroyed. */
  let lifetime = new AbortController();

  const show = (value: string, severity: 'ok' | 'warning' | 'error') =>
    ctx.updateState('last-response', 'status', { value, severity });

  /** Send a request; resolves with the response status, throws a DriverError. */
  const send = async (params: Parameters<typeof buildRequest>[2]): Promise<number> => {
    const { baseUrl, auth, timeoutMs } = settings!;
    const request = buildRequest(baseUrl, auth, params);
    const what = describeRequest(request);
    let response: Response;
    try {
      response = await fetch(request.url, {
        ...request.init,
        redirect: 'manual',
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)]),
      });
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
      const reason = timedOut ? `no answer in ${timeoutMs / 1000} s` : reasonOf(error);
      show(`${what}: ${reason}`, 'error');
      throw new DriverError(timedOut ? 'timeout' : 'unavailable', `${what}: ${reason}`);
    }
    // The body isn't used; read it so the connection can be reused.
    await response.arrayBuffer().catch(() => undefined);
    const status = `${response.status} ${response.statusText}`.trim();
    if (response.status >= 400) {
      show(`${what}: ${status}`, response.status >= 500 ? 'error' : 'warning');
      throw new DriverError('device_error', `${what}: ${status}`);
    }
    show(`${what}: ${status}`, 'ok');
    return response.status;
  };

  const check = async () => {
    await send({ method: 'GET', path: settings!.healthPath });
  };

  return {
    async init(config, secrets) {
      settings = settingsOf(config, secrets);
      try {
        parseBaseUrl(settings.baseUrl);
      } catch (error) {
        ctx.updateStatus('bad_config', messageOf(error));
        throw error;
      }
      lifetime = new AbortController();
      ctx.setEntities([
        { key: 'http', name: 'HTTP', capabilities: { http: {} } },
        { key: 'last-response', name: 'Last response', capabilities: { status: {} } },
      ]);
      show('No requests yet', 'ok');
      if (settings.healthPath !== '') {
        // Unreachable now: reject, and the host retries with backoff.
        await check();
        healthTimer = setInterval(() => {
          check().catch((error: unknown) =>
            ctx.connectionLost(`Health check failed: ${(error as Error).message}`),
          );
        }, options.healthIntervalMs ?? HEALTH_INTERVAL_MS);
      }
    },

    async destroy() {
      clearInterval(healthTimer);
      healthTimer = undefined;
      lifetime.abort();
    },

    async handleCommand(command: LocalCommand) {
      if (command.capability !== 'http' || command.action !== 'request') {
        throw new DriverError('unsupported', 'This device only sends HTTP requests');
      }
      await send(command.params);
    },
  };
}

export default defineDriver({ manifest, create: (ctx) => createHttpDriver(ctx) });
