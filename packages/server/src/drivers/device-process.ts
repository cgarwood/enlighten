/**
 * Runs one device's driver in a child process and supervises it.
 *
 * The child reports into the state store through this class. If the child exits unexpectedly
 * or stops answering heartbeats, it is restarted with backoff; after too many crashes in a
 * short time it is left stopped until an admin restarts the device. Either way the server
 * itself keeps running.
 */
import type { ChildProcess } from 'node:child_process';
import type {
  CommandError,
  CommandResult,
  ConfigWithSecrets,
  DeviceConfig,
  DeviceSecrets,
  LocalBrowseRequest,
  LocalCommand,
  LogLevel,
  SignInFinish,
  SignInStart,
} from '@enlighten/core';
import type { AssetReply, BrowseReply, CommandTarget } from '../commands/router.ts';
import type { Logger } from '../logger.ts';
import type { PowerHint } from '../state/power-monitor.ts';
import type { StateStore } from '../state/store.ts';
import { Backoff, type BackoffOptions } from './backoff.ts';
import { forkDriverHost } from './fork.ts';
import type {
  ChildMessage,
  ConfigFieldsOutcome,
  ParentMessage,
  SignInOutcome,
  VideoSourceOutcome,
} from './ipc.ts';

export interface DeviceProcessOptions {
  deviceId: string;
  /** URL of the driver module (see drivers/registry.ts). */
  driverEntry: string;
  config: DeviceConfig;
  secrets: DeviceSecrets;
  store: StateStore;
  log: Logger;
  /**
   * The driver wants some of its settings changed. Returns all of them as they are now, or
   * undefined if they weren't changed. What it is given is not checked yet.
   */
  onSaveConfig?: (saved: unknown) => ConfigWithSecrets | undefined;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  /** More than this many crashes within `crashWindowMs` stops restarting. */
  maxCrashes?: number;
  crashWindowMs?: number;
  restartBackoff?: BackoffOptions;
  /** How long `stop()` waits for the driver to clean up before killing it. */
  stopTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  /** The answer to give if the child never answers or goes away. */
  fail: (error: CommandError) => unknown;
  timer: NodeJS.Timeout;
}

const failed = (error: CommandError) => ({ ok: false as const, error });

/** Abandon a request the child never answered after this long, so the map can't grow. */
const PENDING_REQUEST_LIMIT_MS = 30_000;

export class DeviceProcess implements CommandTarget {
  readonly deviceId: string;
  readonly #options: DeviceProcessOptions;
  readonly #store: StateStore;
  readonly #log: Logger;
  readonly #restartBackoff: Backoff;

  #config: DeviceConfig;
  #secrets: DeviceSecrets;
  #child: ChildProcess | undefined;
  #stopping = false;
  #crashTimes: number[] = [];
  #restartTimer: NodeJS.Timeout | undefined;
  #heartbeatTimer: NodeJS.Timeout | undefined;
  #lastPong = 0;
  #spawnedAt = 0;
  #nextRequestId = 1;
  #pending = new Map<number, PendingRequest>();
  #exited: Promise<void> = Promise.resolve();
  #unwatch: (() => void) | undefined;
  #power: PowerHint | undefined;

  constructor(options: DeviceProcessOptions) {
    this.deviceId = options.deviceId;
    this.#options = options;
    this.#store = options.store;
    this.#log = options.log;
    this.#config = options.config;
    this.#secrets = options.secrets;
    this.#restartBackoff = new Backoff(options.restartBackoff);
  }

  get running(): boolean {
    return this.#child !== undefined;
  }

  /** The child's process id, for tests and diagnostics. */
  get pid(): number | undefined {
    return this.#child?.pid;
  }

  start(): void {
    this.#stopping = false;
    // Automations can start or stop watching this device's events at any time.
    this.#unwatch ??= this.#store.subscribe((event) => {
      if (event.type === 'subscriptions' && event.deviceId === this.deviceId) {
        this.#postSubscriptions();
      }
    });
    this.#spawn();
  }

  #postSubscriptions(): void {
    this.#post({ t: 'subscriptions', subscriptions: this.#store.subscriptions(this.deviceId) });
  }

  /** Ask the driver to disconnect cleanly, killing it if it takes too long. */
  async stop(): Promise<void> {
    this.#stopping = true;
    this.#unwatch?.();
    this.#unwatch = undefined;
    clearTimeout(this.#restartTimer);
    const child = this.#child;
    if (!child) return;
    this.#post({ t: 'stop' });
    const killTimer = setTimeout(() => child.kill('SIGKILL'), this.#options.stopTimeoutMs ?? 3_000);
    await this.#exited;
    clearTimeout(killTimer);
  }

  updateConfig(config: DeviceConfig, secrets: DeviceSecrets): void {
    this.#config = config;
    this.#secrets = secrets;
    this.#post({ t: 'config', config, secrets });
  }

  /** Its power came on or went off (see state/power-monitor.ts). */
  setPower(hint: PowerHint): void {
    this.#power = hint;
    this.#post({ t: 'power', ...hint });
  }

  sendCommand(command: LocalCommand): Promise<CommandResult> {
    return this.#request((id) => ({ t: 'command', id, command }), failed);
  }

  /** Ask the driver for one level of a browse entity's tree. */
  browse(request: LocalBrowseRequest): Promise<BrowseReply> {
    return this.#request((id) => ({ t: 'browse', id, request }), failed);
  }

  /** Ask the driver for an asset, such as a thumbnail. */
  fetchAsset(path: string): Promise<AssetReply> {
    return this.#request((id) => ({ t: 'asset', id, path }), failed);
  }

  /** Ask the driver how to open and encode a `video` entity's source. Not validated yet. */
  videoSource(key: string): Promise<VideoSourceOutcome> {
    return this.#request((id) => ({ t: 'video-source', id, key }), failed);
  }

  /** Start signing in to the device's online account: the page to open. */
  beginSignIn(start: SignInStart): Promise<SignInOutcome> {
    return this.#request((id) => ({ t: 'sign-in', id, step: 'begin', start }), failed);
  }

  /** Finish signing in from the address the browser was sent back to. */
  finishSignIn(finish: SignInFinish): Promise<SignInOutcome> {
    return this.#request((id) => ({ t: 'sign-in', id, step: 'finish', finish }), failed);
  }

  /** Ask a running driver with `dynamicConfig` for its settings form. Not validated yet. */
  configFields(): Promise<ConfigFieldsOutcome> {
    return this.#request((id) => ({ t: 'config-fields', id }), failed);
  }

  /** Send a request to the child and wait for the answer with the same id. */
  #request<T>(build: (id: number) => ParentMessage, fail: (error: CommandError) => T): Promise<T> {
    if (!this.#child) {
      return Promise.resolve(fail({ code: 'unavailable', message: 'The driver is not running' }));
    }
    const id = this.#nextRequestId++;
    return new Promise<T>((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        resolve(fail({ code: 'timeout', message: 'The driver did not answer' }));
      }, PENDING_REQUEST_LIMIT_MS);
      this.#pending.set(id, { resolve: resolve as (result: unknown) => void, fail, timer });
      this.#post(build(id));
    });
  }

  #settle(id: number, result: unknown): void {
    const pending = this.#pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#pending.delete(id);
    pending.resolve(result);
  }

  #spawn(): void {
    const child = forkDriverHost(this.#log);
    this.#child = child;
    this.#spawnedAt = Date.now();
    this.#lastPong = this.#spawnedAt;
    this.#exited = new Promise((resolve) => child.once('exit', () => resolve()));

    child.on('message', (message: ChildMessage) => this.#receive(message));
    child.on('error', (error) => this.#log.error(`Driver process error: ${error.message}`));
    child.once('exit', (code, signal) => this.#handleExit(child, code, signal));

    this.#post({
      t: 'start',
      deviceId: this.deviceId,
      driverEntry: this.#options.driverEntry,
      config: this.#config,
      secrets: this.#secrets,
    });
    this.#postSubscriptions();
    if (this.#power?.on === false) this.#post({ t: 'power', on: false });
    this.#startHeartbeat();
  }

  #receive(message: ChildMessage): void {
    const store = this.#store;
    switch (message.t) {
      case 'log':
        this.#logFromChild(message.level, message.message);
        break;
      case 'status':
        store.setDeviceStatus(this.deviceId, message.status, message.message);
        break;
      case 'save-config': {
        const { config, secrets } = message;
        const now = this.#options.onSaveConfig?.({ config, secrets });
        // For the next process; this one has them.
        if (now) ({ config: this.#config, secrets: this.#secrets } = now);
        break;
      }
      case 'entities':
        store.setDeviceEntities(
          this.deviceId,
          Array.isArray(message.entities) ? message.entities : [],
        );
        break;
      case 'state':
        store.updateState(this.deviceId, message.key, message.capability, message.state);
        break;
      case 'availability':
        store.setEntityAvailability(this.deviceId, message.key, message.availability);
        break;
      case 'telemetry':
        for (const frame of message.frames) {
          store.publishTelemetry(this.deviceId, frame.key, frame.capability, frame.values);
        }
        break;
      case 'event':
        store.publishEvent(this.deviceId, message.key, message.capability, message.event);
        break;
      case 'command-result':
      case 'browse-result':
      case 'config-fields-result':
      case 'sign-in-result':
      case 'video-source-result':
        this.#settle(message.id, message.result);
        break;
      case 'asset-result': {
        const { result } = message;
        this.#settle(
          message.id,
          result.ok
            ? {
                ok: true,
                contentType: result.contentType,
                data: Buffer.from(result.data, 'base64'),
              }
            : result,
        );
        break;
      }
      case 'pong':
        this.#lastPong = Date.now();
        break;
      case 'stopped':
        break;
      default:
        this.#log.warn(`Driver sent an unknown message: ${JSON.stringify(message).slice(0, 200)}`);
    }
  }

  #handleExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.#child !== child) return;
    this.#child = undefined;
    clearInterval(this.#heartbeatTimer);
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.resolve(pending.fail({ code: 'unavailable', message: 'The driver process stopped' }));
      this.#pending.delete(id);
    }
    if (this.#stopping) return;

    const now = Date.now();
    const windowMs = this.#options.crashWindowMs ?? 60_000;
    // A process that ran for a while before exiting starts the backoff over.
    if (now - this.#spawnedAt >= windowMs) this.#restartBackoff.reset();
    this.#crashTimes = [...this.#crashTimes.filter((t) => now - t < windowMs), now];
    const how = signal ? `signal ${signal}` : `code ${code}`;

    if (this.#crashTimes.length > (this.#options.maxCrashes ?? 5)) {
      this.#log.error(`Driver process exited (${how}) and keeps crashing; not restarting`);
      this.#store.setDeviceStatus(
        this.deviceId,
        'unknown_error',
        'The driver keeps crashing. Disable and re-enable the device to try again.',
      );
      return;
    }

    const delay = this.#restartBackoff.next();
    this.#log.warn(`Driver process exited (${how}); restarting in ${delay} ms`);
    this.#store.setDeviceStatus(
      this.deviceId,
      'unknown_error',
      'The driver stopped unexpectedly. Restarting.',
    );
    this.#restartTimer = setTimeout(() => {
      if (!this.#stopping) this.#spawn();
    }, delay);
  }

  #startHeartbeat(): void {
    const interval = this.#options.heartbeatIntervalMs ?? 5_000;
    const timeout = this.#options.heartbeatTimeoutMs ?? 15_000;
    clearInterval(this.#heartbeatTimer);
    this.#heartbeatTimer = setInterval(() => {
      if (Date.now() - this.#lastPong > timeout) {
        this.#log.error(`Driver stopped answering for ${timeout} ms; killing it`);
        this.#child?.kill('SIGKILL');
        return;
      }
      this.#post({ t: 'ping' });
    }, interval);
  }

  #post(message: ParentMessage): void {
    const child = this.#child;
    if (child?.connected) child.send(message);
  }

  #logFromChild(level: LogLevel, message: string): void {
    this.#log[level](message);
  }
}
