/**
 * The video relay: one ffmpeg per watched source, shared by every panel watching it.
 *
 * Panels attach to a `video` entity through the stream endpoint. The first one starts the
 * source's encode (asking its driver how to open it); later ones get the cached init segment and
 * begin at the next keyframe. A panel whose connection can't keep up skips ahead to the next
 * keyframe instead of piling up a backlog. When the last panel leaves, the encode stops after a
 * short grace period. If ffmpeg dies while panels watch, it is restarted with backoff, and a
 * hardware encoder that fails to start falls back to libx264.
 *
 * Only the server knows who watches, so the relay writes the entity's `video` state (idle,
 * starting, live, stale, error, viewers) itself.
 *
 * Two limits keep video from crowding a small server or the AV network: each source's own viewer
 * cap (from its settings), and server-wide caps on running encodes and on viewers.
 */
import {
  VideoSource,
  parseEntityId,
  type EntityId,
  type EntitySnapshot,
  type VideoEncoder,
  type VideoFormat,
  type VideoMeta,
  type VideoRefusal,
  type VideoStateValue,
  type VideoStreamMessage,
} from '@enlighten/core';
import { probeFfmpeg, type FfmpegProbe } from '@enlighten/driver-kit';
import { z } from 'zod';
import type { VideoSourceReply } from '../commands/router.ts';
import { Backoff, type BackoffOptions } from '../drivers/backoff.ts';
import type { Logger } from '../logger.ts';
import type { StateStore, StoreEvent } from '../state/store.ts';
import {
  encodeArgs,
  explainExit,
  startEncoder,
  type EncoderProcess,
  type StartEncoder,
} from './encoder.ts';
import { Fmp4Segmenter } from './fmp4.ts';
import { JpegSplitter } from './jpeg.ts';

/** One panel watching, as the relay sees its socket. */
export interface Viewer {
  /** What the panel asked for; a source in `jpeg` mode sends JPEG whatever was asked. */
  readonly format: VideoFormat;
  /** Bytes still waiting to go out on its connection. */
  readonly bufferedAmount: number;
  sendText(message: VideoStreamMessage): void;
  sendBinary(data: Buffer): void;
  close(code: number, reason: string): void;
}

export interface VideoLimits {
  /** Sources encoding at once, server-wide. */
  maxStreams: number;
  /** Panels watching at once, server-wide. */
  maxViewers: number;
}

export const DEFAULT_VIDEO_LIMITS: VideoLimits = { maxStreams: 4, maxViewers: 24 };

export interface VideoRelayOptions {
  store: StateStore;
  /** Ask a device's driver how to open one of its video entities. */
  sourceFor: (deviceId: string, key: string) => Promise<VideoSourceReply>;
  log: Logger;
  limits?: Partial<VideoLimits>;
  /** Find ffmpeg; by default `ENLIGHTEN_FFMPEG` or the PATH, checked once per start. */
  probe?: () => Promise<FfmpegProbe>;
  start?: StartEncoder;
  /** How long an encode runs on after its last panel leaves. */
  graceMs?: number;
  /** No pictures for this long marks the source stale. */
  staleMs?: number;
  /** No pictures for this long restarts ffmpeg. */
  stallMs?: number;
  backoff?: BackoffOptions;
  now?: () => number;
}

export type Refusal = { ok: false; reason: VideoRefusal; message: string };
export type AttachResult = { ok: true; detach: () => void } | Refusal;
export type SnapshotResult =
  { ok: true; data: Buffer } | Refusal | { ok: false; reason: 'timeout'; message: string };

interface Slot {
  viewer: Viewer;
  /** `start` (and the init segment) sent for the current encode. */
  started: boolean;
  /** Skipping fragments until the next keyframe: just joined, or fell behind. */
  waiting: boolean;
}

interface Run {
  process: EncoderProcess;
  source: VideoSource;
  encoder: VideoEncoder;
  startedAt: number;
  gotData: boolean;
  /** Stopped on purpose; its exit is not a failure. */
  killed: boolean;
  /** Why the watchdog killed it. */
  stalled?: string;
  stderr: string[];
}

const refuse = (reason: VideoRefusal, message: string): Refusal => ({ ok: false, reason, message });

const MAX_STDERR_LINES = 20;
/** A snapshot newer than this is good enough without waiting for the next. */
const FRESH_SNAPSHOT_MS = 2_000;

export class VideoRelay {
  readonly #options: VideoRelayOptions;
  readonly #store: StateStore;
  readonly #log: Logger;
  readonly #limits: VideoLimits;
  readonly #now: () => number;
  readonly #streams = new Map<EntityId, VideoStream>();
  readonly #unsubscribe: () => void;
  readonly #watchdog: NodeJS.Timeout;
  #probe: Promise<FfmpegProbe> | undefined;

  constructor(options: VideoRelayOptions) {
    this.#options = options;
    this.#store = options.store;
    this.#log = options.log;
    this.#limits = { ...DEFAULT_VIDEO_LIMITS, ...options.limits };
    this.#now = options.now ?? Date.now;
    this.#unsubscribe = this.#store.subscribe((event) => this.#onStoreEvent(event));
    this.#watchdog = setInterval(() => {
      for (const stream of this.#streams.values()) stream.tick();
    }, 1_000);
    this.#watchdog.unref();
    // Entities declared before the relay existed.
    this.#markIdle(this.#store.snapshot('*'));
  }

  get limits(): VideoLimits {
    return this.#limits;
  }

  /** Panels watching, server-wide. */
  get viewerCount(): number {
    let n = 0;
    for (const stream of this.#streams.values()) n += stream.viewerCount;
    return n;
  }

  /** Sources encoding (or trying to), server-wide. */
  get activeCount(): number {
    let n = 0;
    for (const stream of this.#streams.values()) if (stream.active) n++;
    return n;
  }

  /** The stream of an entity, for tests. */
  stream(entityId: string): VideoStream | undefined {
    return this.#streams.get(entityId as EntityId);
  }

  /** Start sending an entity's pictures to a panel, or say why not. */
  attach(entityId: string, viewer: Viewer): AttachResult {
    const found = this.#find(entityId);
    if (!found.ok) return found;
    const { stream, meta } = found;
    if (meta.maxViewers !== undefined && stream.viewerCount >= meta.maxViewers) {
      return refuse(
        'viewer-limit',
        `This picture is already on ${meta.maxViewers} panel${meta.maxViewers === 1 ? '' : 's'}, its limit`,
      );
    }
    if (this.viewerCount >= this.#limits.maxViewers) {
      return refuse(
        'viewer-limit',
        `The server is already streaming to ${this.#limits.maxViewers} panels`,
      );
    }
    const capped = this.#streamCap(stream);
    if (capped) return capped;
    return { ok: true, detach: stream.add(viewer) };
  }

  /** The latest still of an entity, starting its source for a moment if nobody watches. */
  async snapshot(entityId: string, timeoutMs = 8_000): Promise<SnapshotResult> {
    const found = this.#find(entityId);
    if (!found.ok) return found;
    const capped = this.#streamCap(found.stream);
    if (capped) return capped;
    const data = await found.stream.snapshot(timeoutMs);
    return data
      ? { ok: true, data }
      : { ok: false, reason: 'timeout', message: 'No picture arrived from the source' };
  }

  /** Stop every encode and close every panel's stream. */
  close(): void {
    clearInterval(this.#watchdog);
    this.#unsubscribe();
    for (const stream of this.#streams.values()) stream.dispose(1001, 'The server is stopping');
    this.#streams.clear();
  }

  #find(entityId: string): { ok: true; stream: VideoStream; meta: VideoMeta } | Refusal {
    const snapshot = this.#store.get(entityId);
    const meta = snapshot?.definition.capabilities.video;
    if (!snapshot || !meta) return refuse('not-found', 'There is no such video');
    if (!snapshot.availability.online) {
      return refuse('unavailable', snapshot.availability.reason ?? 'The source is offline');
    }
    let stream = this.#streams.get(snapshot.definition.id);
    if (!stream) {
      stream = new VideoStream(this, snapshot);
      this.#streams.set(snapshot.definition.id, stream);
    }
    return { ok: true, stream, meta };
  }

  #streamCap(stream: VideoStream): Refusal | undefined {
    if (stream.active || this.activeCount < this.#limits.maxStreams) return undefined;
    return refuse(
      'stream-limit',
      `The server is already encoding ${this.#limits.maxStreams} video sources, its limit`,
    );
  }

  #markIdle(snapshots: EntitySnapshot[]): void {
    for (const snapshot of snapshots) {
      if (!snapshot.definition.capabilities.video || snapshot.state.video) continue;
      this.#store.updateState(snapshot.definition.deviceId, snapshot.definition.key, 'video', {
        state: 'idle',
        viewers: 0,
      });
    }
  }

  #onStoreEvent(event: StoreEvent): void {
    if (event.type === 'entities') {
      this.#markIdle(event.upsert);
      for (const snapshot of event.upsert) {
        const stream = this.#streams.get(snapshot.definition.id);
        if (!stream) continue;
        if (!snapshot.definition.capabilities.video) {
          this.#drop(snapshot.definition.id);
        } else {
          stream.definitionChanged(snapshot);
        }
      }
      for (const id of event.remove) this.#drop(id);
    } else if (event.type === 'availability') {
      for (const [id, availability] of Object.entries(event.changes)) {
        const stream = this.#streams.get(id as EntityId);
        if (!stream) continue;
        if (availability.online) stream.resume();
        else stream.halt(availability.reason ?? 'The source is offline');
      }
    }
  }

  #drop(id: EntityId): void {
    const stream = this.#streams.get(id);
    if (!stream) return;
    this.#streams.delete(id);
    stream.dispose(4404, 'The video was removed');
  }

  // --- for VideoStream ---------------------------------------------------------------------

  get store(): StateStore {
    return this.#store;
  }

  get log(): Logger {
    return this.#log;
  }

  get options(): VideoRelayOptions {
    return this.#options;
  }

  now(): number {
    return this.#now();
  }

  ffmpeg(): Promise<FfmpegProbe> {
    if (this.#options.probe) return this.#options.probe();
    // Found once; looked for again only after a failure, so installing ffmpeg needs no restart.
    const probe = (this.#probe ??= probeFfmpeg());
    void probe.then((result) => {
      if (!result.ok && this.#probe === probe) this.#probe = undefined;
    });
    return probe;
  }
}

/** One source: its viewers, its ffmpeg, and what late joiners need. */
export class VideoStream {
  readonly #relay: VideoRelay;
  readonly entityId: EntityId;
  readonly #deviceId: string;
  readonly #key: string;
  readonly #slots = new Set<Slot>();
  readonly #backoff: Backoff;
  #meta: VideoMeta;
  #metaKey: string;
  #run: Run | undefined;
  #generation = 0;
  #active = false;
  #holds = 0;
  #init: { data: Buffer; mime: string } | undefined;
  #jpeg: { data: Buffer; at: number } | undefined;
  #lastDataAt = 0;
  #state: VideoStateValue = 'idle';
  #reason: string | undefined;
  #since = 0;
  #graceTimer: NodeJS.Timeout | undefined;
  #retryTimer: NodeJS.Timeout | undefined;
  /** A hardware encoder failed to start: use libx264 until the settings change. */
  #software = false;
  #snapshotWaiters: ((data: Buffer | undefined) => void)[] = [];

  constructor(relay: VideoRelay, snapshot: EntitySnapshot) {
    this.#relay = relay;
    this.entityId = snapshot.definition.id;
    const parts = parseEntityId(this.entityId)!;
    this.#deviceId = snapshot.definition.deviceId;
    this.#key = parts.entity;
    this.#meta = snapshot.definition.capabilities.video!;
    this.#metaKey = JSON.stringify(this.#meta);
    this.#backoff = new Backoff(relay.options.backoff);
  }

  get viewerCount(): number {
    return this.#slots.size;
  }

  get active(): boolean {
    return this.#active;
  }

  get state(): VideoStateValue {
    return this.#state;
  }

  get reason(): string | undefined {
    return this.#reason;
  }

  /** The encoder in use, for tests and logs. */
  get encoder(): VideoEncoder | undefined {
    return this.#run?.encoder;
  }

  get #mode() {
    return this.#run?.source.mode ?? this.#meta.mode;
  }

  #wanted(): boolean {
    return this.#slots.size > 0 || this.#holds > 0;
  }

  add(viewer: Viewer): () => void {
    const slot: Slot = { viewer, started: false, waiting: true };
    this.#slots.add(slot);
    clearTimeout(this.#graceTimer);
    this.#graceTimer = undefined;
    if (!this.#active) {
      this.#start();
      // Starting when it already was (a retry was pending) sends nothing new.
      if (this.#state !== 'starting') viewer.sendText(this.#statusMessage());
    } else {
      viewer.sendText(this.#statusMessage());
      this.#begin(slot);
    }
    this.#writeState();
    let attached = true;
    return () => {
      if (!attached) return;
      attached = false;
      this.#slots.delete(slot);
      this.#writeState();
      this.#maybeStop();
    };
  }

  async snapshot(timeoutMs: number): Promise<Buffer | undefined> {
    const now = this.#relay.now();
    if (this.#run && this.#jpeg && now - this.#jpeg.at < FRESH_SNAPSHOT_MS) return this.#jpeg.data;
    this.#holds++;
    clearTimeout(this.#graceTimer);
    this.#graceTimer = undefined;
    if (!this.#active) this.#start();
    try {
      return await new Promise<Buffer | undefined>((resolve) => {
        const timer = setTimeout(() => {
          this.#snapshotWaiters = this.#snapshotWaiters.filter((w) => w !== done);
          resolve(undefined);
        }, timeoutMs);
        const done = (data: Buffer | undefined) => {
          clearTimeout(timer);
          resolve(data);
        };
        this.#snapshotWaiters.push(done);
      });
    } finally {
      this.#holds--;
      this.#maybeStop();
    }
  }

  /** The driver declared the entity again; new settings mean a new encode. */
  definitionChanged(snapshot: EntitySnapshot): void {
    const meta = snapshot.definition.capabilities.video!;
    const key = JSON.stringify(meta);
    if (key === this.#metaKey) return;
    this.#meta = meta;
    this.#metaKey = key;
    this.#software = false;
    if (!this.#active) return;
    this.#relay.log.info(`Video ${this.entityId}: settings changed; restarting`);
    this.#halt();
    this.#backoff.reset();
    if (this.#wanted()) this.#start();
  }

  /** The device went offline: stop encoding but keep the panels, which are told why. */
  halt(reason: string): void {
    if (!this.#active && this.#state === 'idle') return;
    this.#halt();
    this.#setState('error', reason);
  }

  /** The device is back. */
  resume(): void {
    if (this.#active || !this.#wanted()) return;
    this.#backoff.reset();
    this.#start();
  }

  /** Stop and close every panel's stream, e.g. the entity is gone. */
  dispose(code: number, reason: string): void {
    this.#halt();
    clearTimeout(this.#graceTimer);
    for (const slot of [...this.#slots]) slot.viewer.close(code, reason);
    this.#slots.clear();
  }

  /** Once a second: notice pictures that stopped. */
  tick(): void {
    const run = this.#run;
    if (!run) return;
    const now = this.#relay.now();
    const staleMs = this.#relay.options.staleMs ?? 4_000;
    const stallMs = this.#relay.options.stallMs ?? 15_000;
    const quietFor = now - Math.max(this.#lastDataAt, run.startedAt);
    if (this.#state === 'live' && now - this.#lastDataAt > staleMs) this.#setState('stale');
    if (quietFor > stallMs && !run.stalled) {
      run.stalled = `No pictures arrived for ${Math.round(quietFor / 1000)} s`;
      this.#relay.log.warn(`Video ${this.entityId}: ${run.stalled}; restarting ffmpeg`);
      run.process.kill();
    }
  }

  #maybeStop(): void {
    if (this.#wanted() || this.#graceTimer) return;
    this.#graceTimer = setTimeout(() => {
      this.#graceTimer = undefined;
      if (this.#wanted()) return;
      this.#relay.log.info(`Video ${this.entityId}: nobody watching; stopping`);
      this.#halt();
      this.#backoff.reset();
      this.#setState('idle');
    }, this.#relay.options.graceMs ?? 10_000);
  }

  /** Stop ffmpeg and any retry, forgetting what it sent. */
  #halt(): void {
    this.#generation++;
    this.#active = false;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    const run = this.#run;
    this.#run = undefined;
    if (run) {
      run.killed = true;
      run.process.kill();
    }
    this.#init = undefined;
    this.#jpeg = undefined;
    for (const slot of this.#slots) slot.started = false;
    const waiters = this.#snapshotWaiters;
    this.#snapshotWaiters = [];
    for (const waiter of waiters) waiter(undefined);
  }

  #start(): void {
    this.#active = true;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    const generation = ++this.#generation;
    this.#setState('starting');
    void this.#launch(generation);
  }

  async #launch(generation: number): Promise<void> {
    const relay = this.#relay;
    const reply = await relay.options.sourceFor(this.#deviceId, this.#key);
    if (generation !== this.#generation) return;
    if (!reply.ok) return this.#fail(reply.error.message);
    const parsed = VideoSource.safeParse(reply.source);
    if (!parsed.success) {
      relay.log.warn(
        `Video ${this.entityId}: the driver gave a bad source: ${z.prettifyError(parsed.error)}`,
      );
      return this.#fail('The driver described the source wrongly');
    }
    const source = parsed.data;
    const ffmpeg = await relay.ffmpeg();
    if (generation !== this.#generation) return;
    if (!ffmpeg.ok) return this.#fail(ffmpeg.reason);

    const encoder: VideoEncoder = this.#software ? 'libx264' : source.encoder;
    const args = encodeArgs(source, encoder);
    relay.log.info(
      `Video ${this.entityId}: starting ${source.label}, ${source.width}x${source.height} ${source.fps} fps, ${source.mode === 'h264' ? `${encoder} ${source.bitrateKbps} kbit/s` : 'JPEG'}`,
    );
    relay.log.debug(`ffmpeg ${args.join(' ')}`);
    let process: EncoderProcess;
    try {
      process = (relay.options.start ?? startEncoder)(ffmpeg.command, args, source.mode);
    } catch (error) {
      return this.#fail(`ffmpeg could not be started: ${(error as Error).message}`);
    }
    const run: Run = {
      process,
      source,
      encoder,
      startedAt: relay.now(),
      gotData: false,
      killed: false,
      stderr: [],
    };
    this.#run = run;
    for (const slot of this.#slots) slot.started = false;

    const mp4 = new Fmp4Segmenter();
    const jpeg = new JpegSplitter();
    const broken = (error: unknown) => {
      if (this.#run !== run) return;
      run.stalled = (error as Error).message;
      relay.log.warn(`Video ${this.entityId}: ${run.stalled}; restarting ffmpeg`);
      process.kill();
    };
    process.mp4?.on('data', (chunk: Buffer) => {
      if (this.#run !== run) return;
      try {
        for (const segment of mp4.push(chunk)) {
          if (segment.kind === 'init') this.#onInit(segment.data, segment.codec);
          else this.#onFragment(run, segment.data, segment.keyframe);
        }
      } catch (error) {
        broken(error);
      }
    });
    process.jpeg.on('data', (chunk: Buffer) => {
      if (this.#run !== run) return;
      try {
        for (const frame of jpeg.push(chunk)) this.#onJpeg(run, frame);
      } catch (error) {
        broken(error);
      }
    });
    // Streams error (EPIPE, EOF) when the process dies; its exit says what happened.
    process.mp4?.on('error', () => {});
    process.jpeg.on('error', () => {});
    process.stderr.on('error', () => {});
    let partial = '';
    process.stderr.on('data', (chunk: Buffer) => {
      const lines = (partial + chunk.toString('utf8')).split(/\r?\n/);
      partial = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        run.stderr.push(line);
        if (run.stderr.length > MAX_STDERR_LINES) run.stderr.shift();
      }
    });
    process.onError((error) => {
      if (partial) run.stderr.push(partial);
      this.#exited(run, null, error.message);
    });
    process.onExit((code) => {
      if (partial) run.stderr.push(partial);
      partial = '';
      this.#exited(run, code);
    });
  }

  #exited(run: Run, code: number | null, startError?: string): void {
    if (this.#run !== run) return;
    this.#run = undefined;
    this.#init = undefined;
    for (const slot of this.#slots) slot.started = false;
    if (run.killed) return;
    const reason =
      run.stalled ??
      (startError ? `ffmpeg could not be started: ${startError}` : explainExit(run.stderr, code));
    const log = this.#relay.log;
    log.warn(
      `Video ${this.entityId}: ffmpeg exited (${code ?? 'killed'}): ${reason}${run.stderr.length ? `\n${run.stderr.join('\n')}` : ''}`,
    );
    if (!run.gotData && run.encoder !== 'libx264' && run.source.mode === 'h264' && !run.stalled) {
      log.warn(`Video ${this.entityId}: ${run.encoder} didn't start; using libx264 instead`);
      this.#software = true;
      if (this.#wanted()) this.#start();
      return;
    }
    this.#fail(reason);
  }

  #fail(reason: string): void {
    this.#run = undefined;
    this.#setState('error', reason);
    if (!this.#wanted()) {
      this.#active = false;
      return;
    }
    const delay = this.#backoff.next();
    const generation = this.#generation;
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      if (generation === this.#generation && this.#wanted()) this.#start();
      else if (generation === this.#generation) this.#active = false;
    }, delay);
  }

  #gotData(run: Run): void {
    this.#lastDataAt = this.#relay.now();
    if (!run.gotData) {
      run.gotData = true;
      this.#backoff.reset();
    }
    if (this.#state !== 'live') this.#setState('live');
  }

  #formatOf(slot: Slot): VideoFormat {
    return this.#mode === 'jpeg' ? 'jpeg' : slot.viewer.format;
  }

  /** Send a panel what it needs to start showing the current encode, if it is there yet. */
  #begin(slot: Slot): void {
    const run = this.#run;
    if (!run) return;
    const format = this.#formatOf(slot);
    const { mode, width, height, fps } = run.source;
    if (format === 'h264') {
      if (!this.#init) return;
      slot.viewer.sendText({
        type: 'start',
        format,
        mode,
        mime: this.#init.mime,
        width,
        height,
        fps,
      });
      slot.viewer.sendBinary(this.#init.data);
      slot.waiting = true;
    } else {
      if (!this.#jpeg) return;
      slot.viewer.sendText({ type: 'start', format, mode, width, height, fps });
      slot.viewer.sendBinary(this.#jpeg.data);
    }
    slot.started = true;
  }

  #onInit(data: Buffer, codec: string | undefined): void {
    const mime = `video/mp4; codecs="${codec ?? 'avc1.4d401e'}"`;
    this.#init = { data, mime };
    for (const slot of this.#slots) {
      if (this.#formatOf(slot) === 'h264') this.#begin(slot);
    }
  }

  #onFragment(run: Run, data: Buffer, keyframe: boolean): void {
    this.#gotData(run);
    // About two seconds of video may wait on a connection before it skips ahead.
    const high = Math.max(256 * 1024, run.source.bitrateKbps * 250);
    const low = high / 4;
    for (const slot of this.#slots) {
      if (!slot.started || this.#formatOf(slot) !== 'h264') continue;
      const buffered = slot.viewer.bufferedAmount;
      if (slot.waiting) {
        if (!keyframe || buffered > low) continue;
        slot.waiting = false;
      } else if (buffered > high) {
        slot.waiting = true;
        continue;
      }
      slot.viewer.sendBinary(data);
    }
  }

  #onJpeg(run: Run, data: Buffer): void {
    this.#jpeg = { data, at: this.#relay.now() };
    // In h264 mode the stills come once a second; the fragments say whether it is live.
    if (run.source.mode === 'jpeg') this.#gotData(run);
    const waiters = this.#snapshotWaiters;
    this.#snapshotWaiters = [];
    for (const waiter of waiters) waiter(data);
    const limit = Math.max(128 * 1024, data.length * 2);
    for (const slot of this.#slots) {
      if (this.#formatOf(slot) !== 'jpeg') continue;
      if (!slot.started) this.#begin(slot);
      else if (slot.viewer.bufferedAmount <= limit) slot.viewer.sendBinary(data);
    }
  }

  #statusMessage(): VideoStreamMessage {
    return this.#reason === undefined
      ? { type: 'status', state: this.#state }
      : { type: 'status', state: this.#state, reason: this.#reason };
  }

  #setState(state: VideoStateValue, reason?: string): void {
    if (state === this.#state && reason === this.#reason) return;
    this.#state = state;
    this.#reason = reason;
    this.#since = this.#relay.now();
    const message = this.#statusMessage();
    for (const slot of this.#slots) slot.viewer.sendText(message);
    this.#writeState();
  }

  #writeState(): void {
    this.#relay.store.updateState(this.#deviceId, this.#key, 'video', {
      state: this.#state,
      viewers: this.#slots.size,
      ...(this.#reason === undefined ? {} : { reason: this.#reason.slice(0, 1_000) }),
      ...(this.#since ? { since: this.#since } : {}),
    });
  }
}
