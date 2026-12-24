/**
 * Plays a `video` entity from the server's stream endpoint (see docs/protocol.md, "Live video").
 *
 * H.264 arrives as fragmented MP4 and goes into a Media Source: `ManagedMediaSource` where the
 * browser has it (Safari on iPad and iPhone, which has no plain `MediaSource` on iPhone), else
 * `MediaSource`. Without either, or when asked, the server sends JPEG stills instead, drawn in an
 * <img>. The player keeps close to the live edge, trims what it has played, reconnects with
 * backoff, and lets go of the stream while the page is hidden, so a sleeping tablet doesn't keep
 * a source encoding.
 */
import {
  videoStreamPath,
  type VideoFormat,
  type VideoRefusal,
  type VideoStateValue,
  type VideoStreamMessage,
} from '@enlighten/core';

export type PlayerFormat = 'auto' | VideoFormat;

export interface PlayerStatus {
  /** `connecting` until the server answers; then the source's own state. */
  state: 'connecting' | VideoStateValue;
  reason?: string;
  /** Why the server won't stream, while it won't. */
  refused?: { reason: VideoRefusal; message: string };
  /** What is playing. */
  format?: VideoFormat;
}

export interface PlayerOptions {
  entityId: string;
  video: HTMLVideoElement;
  image: HTMLImageElement;
  format: PlayerFormat;
  onStatus: (status: PlayerStatus) => void;
  /** A picture arrived. */
  onFrame: () => void;
}

type MediaSourceClass = typeof MediaSource;

/** `ManagedMediaSource` (Safari 17+), else `MediaSource`, else none. */
export function mediaSourceClass(): MediaSourceClass | undefined {
  const w = window as unknown as {
    ManagedMediaSource?: MediaSourceClass;
    MediaSource?: MediaSourceClass;
  };
  return w.ManagedMediaSource ?? w.MediaSource;
}

/** Whether this browser can play the H.264 stream at all. */
export function canPlayH264(): boolean {
  const MS = mediaSourceClass();
  return !!MS && MS.isTypeSupported('video/mp4; codecs="avc1.4d401e"');
}

/** How far behind the newest picture playback may fall before it jumps forward, in seconds. */
const MAX_LAG_S = 1.5;
/** Seconds of played video to keep. */
const KEEP_S = 6;
/** Appends waiting for the SourceBuffer beyond this mean it can't keep up: start over. */
const MAX_QUEUE = 60;

export class VideoPlayer {
  readonly #options: PlayerOptions;
  #socket: WebSocket | undefined;
  #stopped = true;
  #retryTimer: number | undefined;
  #retryMs = 1_000;
  #status: PlayerStatus = { state: 'connecting' };
  /** The format asked of the server; drops to jpeg when H.264 turns out not to play. */
  #format: VideoFormat;
  // H.264 playback.
  #mediaSource: MediaSource | undefined;
  #buffer: SourceBuffer | undefined;
  #queue: ArrayBuffer[] = [];
  #objectUrl: string | undefined;
  // JPEG playback.
  #imageUrl: string | undefined;

  constructor(options: PlayerOptions) {
    this.#options = options;
    this.#format = options.format === 'jpeg' || !canPlayH264() ? 'jpeg' : 'h264';
    // A Media Source can't be played on an AirPlay screen; say so, or Safari won't use it.
    options.video.disableRemotePlayback = true;
    options.video.muted = true;
    options.video.playsInline = true;
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    document.addEventListener('visibilitychange', this.#onVisibility);
    if (!document.hidden) this.#connect();
  }

  stop(): void {
    this.#stopped = true;
    document.removeEventListener('visibilitychange', this.#onVisibility);
    this.#disconnect();
    this.#resetMedia();
    if (this.#imageUrl) URL.revokeObjectURL(this.#imageUrl);
    this.#imageUrl = undefined;
  }

  #onVisibility = () => {
    if (this.#stopped) return;
    if (document.hidden) this.#disconnect();
    else if (!this.#socket) this.#connect();
  };

  /** Change some of the status; a key given as undefined is cleared. */
  #setStatus(changes: { [K in keyof PlayerStatus]?: PlayerStatus[K] | undefined }): void {
    const next: Record<string, unknown> = { ...this.#status, ...changes };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    this.#status = next as unknown as PlayerStatus;
    this.#options.onStatus(this.#status);
  }

  #connect(): void {
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    const url = new URL(
      videoStreamPath(this.#options.entityId, this.#format),
      window.location.href,
    );
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    this.#socket = socket;
    // A refusal stands until the server says otherwise, so the panel doesn't flicker.
    this.#setStatus({ state: 'connecting', reason: undefined, format: undefined });
    socket.onmessage = (event) => {
      if (this.#socket !== socket) return;
      if (typeof event.data === 'string')
        this.#onMessage(JSON.parse(event.data) as VideoStreamMessage);
      else this.#onBinary(event.data as ArrayBuffer);
    };
    socket.onclose = (event) => {
      if (this.#socket !== socket) return;
      this.#socket = undefined;
      if (this.#stopped || document.hidden) return;
      // Refused: wait longer before asking again; a limit won't clear in a second.
      const refused = this.#status.refused;
      const delay = refused ? (refused.reason === 'not-found' ? 30_000 : 10_000) : this.#retryMs;
      this.#retryMs = Math.min(this.#retryMs * 2, 10_000);
      if (!refused) this.#setStatus({ state: 'connecting', reason: event.reason || undefined });
      this.#retryTimer = window.setTimeout(() => this.#connect(), delay);
    };
  }

  #disconnect(): void {
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close();
  }

  #onMessage(message: VideoStreamMessage): void {
    switch (message.type) {
      case 'status':
        this.#setStatus({ state: message.state, reason: message.reason, refused: undefined });
        if (message.state === 'live') this.#retryMs = 1_000;
        return;
      case 'refused':
        this.#setStatus({ refused: { reason: message.reason, message: message.message } });
        return;
      case 'start':
        this.#setStatus({ format: message.format });
        if (message.format === 'h264')
          this.#startMedia(message.mime ?? 'video/mp4; codecs="avc1.4d401e"');
        else this.#resetMedia();
        return;
    }
  }

  #onBinary(data: ArrayBuffer): void {
    this.#options.onFrame();
    if (this.#status.format === 'jpeg') {
      const url = URL.createObjectURL(new Blob([data], { type: 'image/jpeg' }));
      const image = this.#options.image;
      const old = this.#imageUrl;
      this.#imageUrl = url;
      image.onload = () => {
        if (old) URL.revokeObjectURL(old);
      };
      image.src = url;
      return;
    }
    if (!this.#mediaSource) return;
    this.#queue.push(data);
    if (this.#queue.length > MAX_QUEUE) {
      // Reconnect: the server sends the init segment and the next keyframe.
      this.#disconnect();
      this.#connect();
      return;
    }
    this.#pump();
  }

  #startMedia(mime: string): void {
    this.#resetMedia();
    const MS = mediaSourceClass();
    if (!MS || !MS.isTypeSupported(mime)) {
      // This browser can't play what the server sends: ask for stills instead.
      this.#format = 'jpeg';
      this.#disconnect();
      this.#connect();
      return;
    }
    const mediaSource = new MS();
    this.#mediaSource = mediaSource;
    const video = this.#options.video;
    this.#objectUrl = URL.createObjectURL(mediaSource);
    video.src = this.#objectUrl;
    mediaSource.addEventListener('sourceopen', () => {
      if (this.#mediaSource !== mediaSource) return;
      try {
        const buffer = mediaSource.addSourceBuffer(mime);
        buffer.mode = 'segments';
        buffer.addEventListener('updateend', () => this.#afterAppend());
        this.#buffer = buffer;
        this.#pump();
      } catch {
        this.#format = 'jpeg';
        this.#disconnect();
        this.#connect();
      }
    });
    void video.play().catch(() => {});
  }

  #resetMedia(): void {
    this.#queue = [];
    this.#buffer = undefined;
    this.#mediaSource = undefined;
    const video = this.#options.video;
    if (this.#objectUrl) {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(this.#objectUrl);
      this.#objectUrl = undefined;
    }
  }

  #pump(): void {
    const buffer = this.#buffer;
    if (!buffer || buffer.updating) return;
    const next = this.#queue.shift();
    if (!next) return;
    try {
      buffer.appendBuffer(next);
    } catch (error) {
      if ((error as DOMException).name === 'QuotaExceededError') {
        // Full: drop everything played and try again.
        this.#queue.unshift(next);
        this.#trim(0);
      } else {
        this.#disconnect();
        this.#connect();
      }
    }
  }

  #afterAppend(): void {
    const buffer = this.#buffer;
    const video = this.#options.video;
    if (!buffer || buffer.buffered.length === 0) return this.#pump();
    const end = buffer.buffered.end(buffer.buffered.length - 1);
    const start = buffer.buffered.start(0);
    // Stay near the newest picture: jump ahead if playback fell behind (or never started).
    if (end - video.currentTime > MAX_LAG_S || video.currentTime < start) {
      video.currentTime = Math.max(start, end - 0.2);
    }
    if (video.paused) void video.play().catch(() => {});
    if (video.currentTime - start > KEEP_S * 2) this.#trim(KEEP_S);
    else this.#pump();
  }

  /** Remove what was played more than `keepS` seconds ago. */
  #trim(keepS: number): void {
    const buffer = this.#buffer;
    if (!buffer || buffer.updating || buffer.buffered.length === 0) return;
    const removeTo = this.#options.video.currentTime - keepS;
    if (removeTo <= buffer.buffered.start(0)) return this.#pump();
    try {
      buffer.remove(buffer.buffered.start(0), removeTo);
    } catch {
      this.#pump();
    }
  }
}
