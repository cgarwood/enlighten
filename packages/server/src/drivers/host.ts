/**
 * The driver host: the runtime inside each driver's child process.
 *
 * It loads the driver, implements `DriverContext` by sending IPC messages to the server, and
 * owns the connection lifecycle: it calls `init`, retries with backoff when connecting fails
 * or the connection is lost, applies config changes and carries out commands. A driver that
 * `managesConnection` is only started and stopped; its own status says if it is connected. It is a
 * plain class (see child.ts for the process wiring) so it can be tested in-process.
 */
import {
  anyListenerMatches,
  DriverError,
  MAX_ASSET_BYTES,
  type CommandError,
  type CommandResult,
  type DeviceConfig,
  type DeviceSecrets,
  type DeviceStatus,
  type Driver,
  type DriverContext,
  type DriverInstance,
  type EventSubscription,
  type LocalBrowseRequest,
  type LocalCommand,
} from '@enlighten/core';
import { Backoff, type BackoffOptions } from './backoff.ts';
import type {
  AssetOutcome,
  BrowseOutcome,
  ChildMessage,
  ConfigFieldsOutcome,
  ParentMessage,
  SignInOutcome,
  TelemetryItem,
  VideoSourceOutcome,
} from './ipc.ts';

type DriverStatus = Exclude<DeviceStatus, 'disabled'>;

export interface DriverHostOptions {
  send: (message: ChildMessage) => void;
  load: (entry: string) => Promise<Driver>;
  /** Called once the driver is destroyed after a `stop` message. */
  onStopped?: () => void;
  backoff?: BackoffOptions;
  /** A connection that lasts this long resets the backoff. */
  stableAfterMs?: number;
  /** Telemetry frames are batched and sent at most this often. */
  telemetryIntervalMs?: number;
  /** At most this many events a second leave the process; the rest are dropped. */
  maxEventsPerSecond?: number;
  now?: () => number;
}

/** The longest wait between attempts while a device is starting up. */
const EAGER_RETRY_MS = 4_000;

type Phase = 'idle' | 'connecting' | 'connected' | 'waiting' | 'stopping' | 'failed';

export class DriverHost {
  readonly #send: (message: ChildMessage) => void;
  readonly #load: (entry: string) => Promise<Driver>;
  readonly #onStopped: () => void;
  readonly #backoff: Backoff;
  readonly #stableAfterMs: number;
  readonly #telemetryIntervalMs: number;
  readonly #maxEventsPerSecond: number;
  readonly #now: () => number;

  #phase: Phase = 'idle';
  #instance: DriverInstance | undefined;
  /** The driver reconnects by itself; see `DriverManifest.managesConnection`. */
  #managesConnection = false;
  #config: DeviceConfig = {};
  #secrets: DeviceSecrets = {};
  /** Increases on every connection attempt, so stale attempts can tell they are stale. */
  #generation = 0;
  #connectedAt = 0;
  #retryTimer: NodeJS.Timeout | undefined;
  /** Its power is off, so failing to connect is not worth a warning in the log. */
  #powerOff = false;
  /** Until then the device is probably starting up: try often. */
  #eagerUntil = 0;
  /** The last status the driver itself reported during the current attempt. */
  #driverStatus: DriverStatus | undefined;
  /** A warning reported while connecting, sent once connected: a warned device counts as usable. */
  #heldWarning: { message: string | undefined } | undefined;
  #telemetry = new Map<string, TelemetryItem>();
  #telemetryTimer: NodeJS.Timeout | undefined;
  #subscriptions: EventSubscription[] = [];
  /** Events sent in the current one-second window, and when it started. */
  #eventWindow = { start: 0, count: 0, dropped: 0 };

  constructor(options: DriverHostOptions) {
    this.#send = options.send;
    this.#load = options.load;
    this.#onStopped = options.onStopped ?? (() => {});
    this.#backoff = new Backoff(options.backoff);
    this.#stableAfterMs = options.stableAfterMs ?? 60_000;
    this.#telemetryIntervalMs = options.telemetryIntervalMs ?? 16;
    this.#maxEventsPerSecond = options.maxEventsPerSecond ?? 200;
    this.#now = options.now ?? Date.now;
  }

  get phase(): Phase {
    return this.#phase;
  }

  async handle(message: ParentMessage): Promise<void> {
    switch (message.t) {
      case 'start':
        return this.#start(message.deviceId, message.driverEntry, message.config, message.secrets);
      case 'config':
        return this.#updateConfig(message.config, message.secrets);
      case 'command':
        this.#send({
          t: 'command-result',
          id: message.id,
          result: await this.#command(message.command),
        });
        return;
      case 'browse':
        this.#send({
          t: 'browse-result',
          id: message.id,
          result: await this.#browse(message.request),
        });
        return;
      case 'asset':
        this.#send({ t: 'asset-result', id: message.id, result: await this.#asset(message.path) });
        return;
      case 'video-source':
        this.#send({
          t: 'video-source-result',
          id: message.id,
          result: await this.#videoSource(message.key),
        });
        return;
      case 'sign-in':
        this.#send({ t: 'sign-in-result', id: message.id, result: await this.#signIn(message) });
        return;
      case 'config-fields':
        this.#send({
          t: 'config-fields-result',
          id: message.id,
          result: await this.#configFields(message.load),
        });
        return;
      case 'subscriptions':
        this.#subscriptions = Array.isArray(message.subscriptions) ? message.subscriptions : [];
        if (this.#phase === 'connected') this.#notifySubscriptions();
        return;
      case 'power':
        this.#powerOff = !message.on;
        if (message.on) await this.#powerCameOn(message.startupMs);
        return;
      case 'ping':
        this.#send({ t: 'pong' });
        return;
      case 'stop':
        return this.#stop();
    }
  }

  async #start(
    deviceId: string,
    entry: string,
    config: DeviceConfig,
    secrets: DeviceSecrets,
  ): Promise<void> {
    if (this.#phase !== 'idle') return;
    this.#config = config;
    this.#secrets = secrets;
    try {
      await this.#create(deviceId, entry);
    } catch (error) {
      this.#phase = 'failed';
      this.#log('error', `Driver failed to load: ${describeError(error)}`);
      this.#status('unknown_error', 'Driver failed to load');
      return;
    }
    await this.#connect();
  }

  async #create(deviceId: string, entry: string): Promise<DriverInstance> {
    const driver = await this.#load(entry);
    this.#managesConnection = driver.manifest.managesConnection ?? false;
    return (this.#instance = driver.create(this.#context(deviceId)));
  }

  /** Whether the device can be used: a self-connecting driver may be running but not connected. */
  #usable(): boolean {
    return (
      this.#phase === 'connected' &&
      (!this.#managesConnection || isConnectedStatus(this.#driverStatus))
    );
  }

  #context(deviceId: string): DriverContext {
    // Calls arriving while stopping are dropped: the server no longer wants them.
    const live = () => this.#phase !== 'stopping' && this.#phase !== 'failed';
    return {
      deviceId,
      log: (level, message) => this.#log(level, message),
      updateStatus: (status, message) => {
        if (!live()) return;
        // Such a driver says "disconnected" while being destroyed; that would hide why it was.
        if (this.#managesConnection && this.#phase === 'waiting') return;
        this.#driverStatus = status;
        this.#heldWarning = undefined;
        if (status === 'unknown_warning' && this.#phase === 'connecting') {
          this.#heldWarning = { message };
          return;
        }
        this.#status(status, message);
      },
      saveConfig: (config, secrets = {}) => {
        if (!live()) return;
        // Also for the next `init`, which can come before the server says anything.
        this.#config = { ...this.#config, ...config };
        this.#secrets = { ...this.#secrets, ...secrets };
        this.#send({ t: 'save-config', config, secrets });
      },
      setEntities: (entities) => {
        if (live()) this.#send({ t: 'entities', entities });
      },
      updateState: (key, capability, state) => {
        if (live()) this.#send({ t: 'state', key, capability, state });
      },
      setEntityAvailability: (key, availability) => {
        if (live()) this.#send({ t: 'availability', key, availability });
      },
      publishTelemetry: (key, capability, values) => {
        if (live()) this.#queueTelemetry({ key, capability, values });
      },
      emitEvent: (key, capability, event) => {
        if (!this.#usable()) return;
        const fields = event as Record<string, unknown>;
        if (!anyListenerMatches(this.#subscriptions, key, capability, fields)) return;
        if (this.#allowEvent()) this.#send({ t: 'event', key, capability, event });
      },
      connectionLost: (reason) => {
        if (this.#phase === 'connected') void this.#handleLoss(reason);
      },
    };
  }

  async #connect(): Promise<void> {
    const instance = this.#instance;
    if (!instance) return;
    const generation = ++this.#generation;
    this.#phase = 'connecting';
    this.#driverStatus = undefined;
    this.#heldWarning = undefined;
    this.#status('connecting');

    try {
      await instance.init(this.#config, this.#secrets);
    } catch (error) {
      if (generation !== this.#generation || this.#phase !== 'connecting') return;
      const message = describeError(error);
      this.#log(this.#powerOff ? 'debug' : 'warn', `Connecting failed: ${message}`);
      const status = isFailureStatus(this.#driverStatus)
        ? this.#driverStatus
        : 'connection_failure';
      this.#status(status, message);
      this.#phase = 'waiting';
      await this.#safeDestroy();
      this.#scheduleRetry(generation);
      return;
    }

    if (generation !== this.#generation || this.#phase !== 'connecting') return;
    this.#phase = 'connected';
    this.#connectedAt = this.#now();
    // A driver that reported nothing, or only "connecting", is now connected.
    if (
      !this.#managesConnection &&
      (this.#driverStatus === undefined || this.#driverStatus === 'connecting')
    ) {
      this.#status('ok');
    }
    const warning = this.#heldWarning as { message: string | undefined } | undefined;
    this.#heldWarning = undefined;
    if (warning) this.#status('unknown_warning', warning.message);
    this.#notifySubscriptions();
  }

  #notifySubscriptions(): void {
    try {
      this.#instance?.subscriptionsChanged?.(this.#subscriptions);
    } catch (error) {
      this.#log('warn', `subscriptionsChanged() threw: ${describeError(error)}`);
    }
  }

  /** A fixed one-second window: a runaway stream can't flood the server. */
  #allowEvent(): boolean {
    const now = this.#now();
    const window = this.#eventWindow;
    if (now - window.start >= 1000) {
      if (window.dropped > 0) {
        this.#log('warn', `Dropped ${window.dropped} events: over ${this.#maxEventsPerSecond}/s`);
      }
      this.#eventWindow = { start: now, count: 0, dropped: 0 };
    }
    if (this.#eventWindow.count >= this.#maxEventsPerSecond) {
      this.#eventWindow.dropped++;
      return false;
    }
    this.#eventWindow.count++;
    return true;
  }

  async #handleLoss(reason: string): Promise<void> {
    const generation = ++this.#generation;
    if (this.#now() - this.#connectedAt >= this.#stableAfterMs) this.#backoff.reset();
    this.#log('warn', `Connection lost: ${reason}`);
    this.#status('disconnected', reason);
    this.#phase = 'waiting';
    await this.#safeDestroy();
    this.#scheduleRetry(generation);
  }

  async #powerCameOn(startupMs: number): Promise<void> {
    this.#eagerUntil = this.#now() + startupMs;
    this.#backoff.reset();
    if (this.#phase !== 'waiting' || this.#retryTimer === undefined) return;
    this.#cancelRetry();
    await this.#connect();
  }

  #scheduleRetry(generation: number): void {
    if (generation !== this.#generation || this.#phase === 'stopping') return;
    this.#phase = 'waiting';
    const next = this.#backoff.next();
    const delay = this.#now() < this.#eagerUntil ? Math.min(next, EAGER_RETRY_MS) : next;
    this.#log(
      this.#powerOff ? 'debug' : 'info',
      `Reconnecting in ${Math.round(delay / 100) / 10} s`,
    );
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      if (generation === this.#generation && this.#phase === 'waiting') void this.#connect();
    }, delay);
  }

  async #updateConfig(config: DeviceConfig, secrets: DeviceSecrets): Promise<void> {
    this.#config = config;
    this.#secrets = secrets;
    const instance = this.#instance;
    if (!instance || this.#phase === 'stopping' || this.#phase === 'failed') return;

    if (this.#phase === 'connected' && instance.configUpdated) {
      try {
        await instance.configUpdated(config, secrets);
        return;
      } catch (error) {
        this.#log('warn', `Applying config failed, reconnecting: ${describeError(error)}`);
      }
    }
    // Reconnect from scratch with the new config, without waiting out any backoff.
    this.#generation++;
    this.#cancelRetry();
    this.#backoff.reset();
    this.#phase = 'waiting';
    await this.#safeDestroy();
    await this.#connect();
  }

  async #command(command: LocalCommand): Promise<CommandResult> {
    const instance = this.#instance;
    if (!instance || !this.#usable()) {
      return { ok: false, error: { code: 'unavailable', message: 'The device is not connected' } };
    }
    try {
      await instance.handleCommand(command);
      return { ok: true };
    } catch (error) {
      if (error instanceof DriverError) {
        return { ok: false, error: { code: error.code, message: error.message } };
      }
      this.#log('error', `Command failed: ${describeError(error)}`);
      return { ok: false, error: { code: 'device_error', message: describeError(error) } };
    }
  }

  async #configFields(load?: {
    deviceId: string;
    driverEntry: string;
  }): Promise<ConfigFieldsOutcome> {
    try {
      const instance =
        this.#instance ?? (load && (await this.#create(load.deviceId, load.driverEntry)));
      if (!instance?.getConfigFields) {
        return { ok: false, error: { code: 'unsupported', message: 'It has no settings form' } };
      }
      return { ok: true, fields: await instance.getConfigFields() };
    } catch (error) {
      return { ok: false, error: this.#failure('Getting the settings form', error) };
    }
  }

  async #browse(request: LocalBrowseRequest): Promise<BrowseOutcome> {
    const instance = this.#instance;
    if (!instance || !this.#usable()) {
      return { ok: false, error: { code: 'unavailable', message: 'The device is not connected' } };
    }
    if (!instance.handleBrowse) {
      return { ok: false, error: { code: 'unsupported', message: 'This driver can’t browse' } };
    }
    try {
      return { ok: true, result: await instance.handleBrowse(request) };
    } catch (error) {
      return { ok: false, error: this.#failure('Browse', error) };
    }
  }

  /** Works whether or not the device is connected: a device may need signing in to connect. */
  async #signIn(message: Extract<ParentMessage, { t: 'sign-in' }>): Promise<SignInOutcome> {
    const instance = this.#instance;
    if (!instance || this.#phase === 'stopping' || this.#phase === 'failed') {
      return { ok: false, error: { code: 'unavailable', message: 'The driver is not running' } };
    }
    try {
      if (message.step === 'begin') {
        if (!instance.beginSignIn)
          throw new DriverError('unsupported', 'This driver has no sign-in');
        const { url } = await instance.beginSignIn(message.start);
        return { ok: true, url };
      }
      if (!instance.finishSignIn)
        throw new DriverError('unsupported', 'This driver has no sign-in');
      await instance.finishSignIn(message.finish);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: this.#failure('Signing in', error) };
    }
  }

  async #asset(path: string): Promise<AssetOutcome> {
    const instance = this.#instance;
    if (!instance || !this.#usable()) {
      return { ok: false, error: { code: 'unavailable', message: 'The device is not connected' } };
    }
    if (!instance.fetchAsset) {
      return { ok: false, error: { code: 'not_found', message: 'This driver has no assets' } };
    }
    try {
      const asset = await instance.fetchAsset(path);
      if (asset.data.byteLength > MAX_ASSET_BYTES) {
        return { ok: false, error: { code: 'device_error', message: 'The asset is too large' } };
      }
      return {
        ok: true,
        contentType: asset.contentType,
        data: Buffer.from(asset.data.buffer, asset.data.byteOffset, asset.data.byteLength).toString(
          'base64',
        ),
      };
    } catch (error) {
      return { ok: false, error: this.#failure('Asset', error) };
    }
  }

  async #videoSource(key: string): Promise<VideoSourceOutcome> {
    const instance = this.#instance;
    if (!instance || !this.#usable()) {
      return { ok: false, error: { code: 'unavailable', message: 'The device is not connected' } };
    }
    if (!instance.videoSource) {
      return { ok: false, error: { code: 'unsupported', message: 'This driver has no video' } };
    }
    try {
      return { ok: true, source: await instance.videoSource(key) };
    } catch (error) {
      return { ok: false, error: this.#failure('Video source', error) };
    }
  }

  /** A `DriverError` passes through; anything else is logged and reported as a device error. */
  #failure(what: string, error: unknown): CommandError {
    if (error instanceof DriverError) return { code: error.code, message: error.message };
    this.#log('error', `${what} failed: ${describeError(error)}`);
    return { code: 'device_error', message: describeError(error) };
  }

  async #stop(): Promise<void> {
    if (this.#phase === 'stopping') return;
    this.#generation++;
    this.#phase = 'stopping';
    this.#cancelRetry();
    clearTimeout(this.#telemetryTimer);
    await this.#safeDestroy();
    this.#send({ t: 'stopped' });
    this.#onStopped();
  }

  async #safeDestroy(): Promise<void> {
    try {
      await this.#instance?.destroy();
    } catch (error) {
      this.#log('warn', `destroy() threw: ${describeError(error)}`);
    }
  }

  #cancelRetry(): void {
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
  }

  #queueTelemetry(item: TelemetryItem): void {
    // Only the latest frame per entity and capability matters.
    this.#telemetry.set(`${item.key}#${item.capability}`, item);
    this.#telemetryTimer ??= setTimeout(() => {
      this.#telemetryTimer = undefined;
      const frames = [...this.#telemetry.values()];
      this.#telemetry.clear();
      if (frames.length > 0) this.#send({ t: 'telemetry', frames });
    }, this.#telemetryIntervalMs);
  }

  #status(status: DriverStatus, message?: string): void {
    this.#send(message === undefined ? { t: 'status', status } : { t: 'status', status, message });
  }

  #log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    this.#send({ t: 'log', level, message });
  }
}

function isConnectedStatus(status: DriverStatus | undefined): boolean {
  return status === 'ok' || status === 'unknown_warning';
}

function isFailureStatus(status: DriverStatus | undefined): status is DriverStatus {
  return (
    status !== undefined &&
    status !== 'ok' &&
    status !== 'connecting' &&
    // Would show a device that couldn't be reached as usable.
    status !== 'unknown_warning'
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
