/**
 * Device assets (slide thumbnails and the like) for panels, fetched through the device's
 * driver and kept in a small in-memory cache.
 *
 * Panels never talk to devices directly: a device such as ProPresenter has no password, and
 * a busy panel wall asking it for the same thumbnails would load the presentation machine.
 * Drivers version their asset paths, so a cached entry stays right until it ages out.
 */
import { MAX_ASSET_BYTES, isAssetPath, type CommandError } from '@enlighten/core';
import type { CommandTarget } from '../commands/router.ts';

export interface AssetCacheOptions {
  targetFor: (deviceId: string) => CommandTarget | undefined;
  /** Total bytes kept; the least recently used go first. */
  maxBytes?: number;
  /** Entries older than this are fetched again. */
  maxAgeMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

export type AssetLookup =
  { ok: true; contentType: string; data: Buffer } | { ok: false; error: CommandError };

interface Entry {
  contentType: string;
  data: Buffer;
  at: number;
}

export class AssetCache {
  readonly #targetFor: (deviceId: string) => CommandTarget | undefined;
  readonly #maxBytes: number;
  readonly #maxAgeMs: number;
  readonly #timeoutMs: number;
  readonly #now: () => number;
  /** Map order is recency: the first entry is the least recently used. */
  readonly #entries = new Map<string, Entry>();
  /** Requests in flight, so twenty panels opening the same playlist cost one fetch each. */
  readonly #inFlight = new Map<string, Promise<AssetLookup>>();
  #bytes = 0;

  constructor(options: AssetCacheOptions) {
    this.#targetFor = options.targetFor;
    this.#maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
    this.#maxAgeMs = options.maxAgeMs ?? 60 * 60 * 1000;
    this.#timeoutMs = options.timeoutMs ?? 10_000;
    this.#now = options.now ?? Date.now;
  }

  get(deviceId: string, path: string): Promise<AssetLookup> {
    if (!isAssetPath(path)) {
      return Promise.resolve({ ok: false, error: { code: 'not_found', message: 'No such asset' } });
    }
    const key = `${deviceId}\n${path}`;
    const entry = this.#entries.get(key);
    if (entry && this.#now() - entry.at < this.#maxAgeMs) {
      this.#entries.delete(key);
      this.#entries.set(key, entry);
      return Promise.resolve({ ok: true, contentType: entry.contentType, data: entry.data });
    }
    let pending = this.#inFlight.get(key);
    if (!pending) {
      pending = this.#fetch(deviceId, path).then((result) => {
        this.#inFlight.delete(key);
        if (result.ok) this.#store(key, result.contentType, result.data);
        return result;
      });
      this.#inFlight.set(key, pending);
    }
    return pending;
  }

  /** Forget a device's assets, e.g. when it is removed or reconfigured. */
  forgetDevice(deviceId: string): void {
    for (const [key, entry] of this.#entries) {
      if (key.startsWith(`${deviceId}\n`)) {
        this.#entries.delete(key);
        this.#bytes -= entry.data.byteLength;
      }
    }
  }

  async #fetch(deviceId: string, path: string): Promise<AssetLookup> {
    const target = this.#targetFor(deviceId);
    if (!target?.fetchAsset) {
      return { ok: false, error: { code: 'unavailable', message: 'The device is not running' } };
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<AssetLookup>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({ ok: false, error: { code: 'timeout', message: 'The device did not answer' } }),
        this.#timeoutMs,
      );
    });
    try {
      return await Promise.race([target.fetchAsset(path), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  #store(key: string, contentType: string, data: Buffer): void {
    if (data.byteLength > MAX_ASSET_BYTES || data.byteLength > this.#maxBytes) return;
    const old = this.#entries.get(key);
    if (old) {
      this.#entries.delete(key);
      this.#bytes -= old.data.byteLength;
    }
    this.#entries.set(key, { contentType, data, at: this.#now() });
    this.#bytes += data.byteLength;
    for (const [oldest, entry] of this.#entries) {
      if (this.#bytes <= this.#maxBytes) break;
      this.#entries.delete(oldest);
      this.#bytes -= entry.data.byteLength;
    }
  }
}
