import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoSource, VideoStreamMessage } from '@enlighten/core';
import { fragment, initSegment, jpeg } from '../../test/fixtures/mp4.ts';
import { StateStore } from '../state/store.ts';
import { silentLogger } from '../logger.ts';
import type { EncoderProcess } from './encoder.ts';
import { VideoRelay, type VideoRelayOptions, type Viewer } from './relay.ts';

/** An ffmpeg that sends what the test writes. */
class FakeEncoder implements EncoderProcess {
  readonly mp4 = new PassThrough();
  readonly jpeg = new PassThrough();
  readonly stderr = new PassThrough();
  readonly args: string[];
  killed = false;
  readonly #events = new EventEmitter();

  constructor(args: string[]) {
    this.args = args;
  }

  kill(): void {
    if (this.killed) return;
    this.killed = true;
    queueMicrotask(() => this.#events.emit('exit', null, 'SIGKILL'));
  }

  /** ffmpeg dies by itself, having printed `lines`. */
  die(code: number, ...lines: string[]): void {
    this.stderr.write(lines.map((l) => `${l}\n`).join(''));
    setImmediate(() => this.#events.emit('exit', code, null));
  }

  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void {
    this.#events.once('exit', listener);
  }

  onError(listener: (error: Error) => void): void {
    this.#events.once('error', listener);
  }

  get encoder(): string {
    return this.args[this.args.indexOf('-c:v') + 1]!;
  }
}

class FakeViewer implements Viewer {
  readonly format: 'h264' | 'jpeg';
  bufferedAmount = 0;
  readonly texts: VideoStreamMessage[] = [];
  readonly binaries: Buffer[] = [];
  closed: { code: number; reason: string } | undefined;

  constructor(format: 'h264' | 'jpeg' = 'h264') {
    this.format = format;
  }

  sendText(message: VideoStreamMessage): void {
    this.texts.push(message);
  }

  sendBinary(data: Buffer): void {
    this.binaries.push(data);
  }

  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }

  /** What arrived, as `init`, `key`, `delta` or `jpeg`. */
  get kinds(): string[] {
    return this.binaries.map((b) => {
      const type = b.toString('latin1', 4, 8);
      if (type === 'ftyp') return 'init';
      if (type === 'moof') return b.includes('KEYF') ? 'key' : 'delta';
      return 'jpeg';
    });
  }

  get states(): string[] {
    return this.texts.filter((t) => t.type === 'status').map((t) => t.state);
  }
}

const DEVICE = 'cam1';
const SOURCE: VideoSource = {
  input: ['-f', 'lavfi', '-i', 'testsrc'],
  label: 'Test',
  mode: 'h264',
  width: 640,
  height: 360,
  fps: 15,
  bitrateKbps: 500,
  encoder: 'libx264',
  maxViewers: 3,
};

/** Let streams and promises run. */
const flush = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => {
  for (let i = 0; i < 5; i++) await flush();
};

describe('VideoRelay', () => {
  let store: StateStore;
  let encoders: FakeEncoder[];
  let source: VideoSource;
  let relay: VideoRelay;
  let id: string;

  const makeRelay = (options: Partial<VideoRelayOptions> = {}) => {
    relay?.close();
    relay = new VideoRelay({
      store,
      log: silentLogger,
      sourceFor: async () => ({ ok: true, source }),
      probe: async () => ({
        ok: true,
        command: 'ffmpeg',
        version: { text: '9.0', major: 9, minor: 0 },
      }),
      start: (_command, args) => {
        const encoder = new FakeEncoder(args);
        encoders.push(encoder);
        return encoder;
      },
      graceMs: 5_000,
      backoff: { initialMs: 1_000, jitter: 0 },
      ...options,
    });
  };

  const declare = (maxViewers = 3, mode: 'h264' | 'jpeg' = 'h264') => {
    store.setDeviceEntities(DEVICE, [
      {
        key: 'video',
        name: 'Camera',
        capabilities: { video: { mode, width: 640, height: 360, fps: 15, maxViewers } },
      },
    ]);
  };

  /** The encode starts sending: init, then a keyframe fragment. */
  const goLive = async (encoder = encoders.at(-1)!) => {
    encoder.mp4.write(initSegment());
    encoder.mp4.write(fragment(true));
    await settle();
  };

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    store = new StateStore({ site: 's', room: 'r' });
    store.setDeviceStatus(DEVICE, 'ok');
    declare();
    encoders = [];
    source = { ...SOURCE };
    makeRelay();
    id = store.entityId(DEVICE, 'video');
  });

  afterEach(() => {
    relay.close();
    vi.useRealTimers();
  });

  it('marks video entities idle until someone watches', () => {
    expect(store.get(id)?.state.video).toEqual({ state: 'idle', viewers: 0 });
  });

  it('shares one encode between viewers; a late joiner gets the init segment and starts at a keyframe', async () => {
    const first = new FakeViewer();
    expect(relay.attach(id, first).ok).toBe(true);
    await settle();
    expect(encoders).toHaveLength(1);
    await goLive();
    expect(first.kinds).toEqual(['init', 'key']);
    const start = first.texts.find((t) => t.type === 'start');
    expect(start).toMatchObject({ format: 'h264', mime: 'video/mp4; codecs="avc1.4d401e"' });
    expect(first.states).toEqual(['starting', 'live']);

    encoders[0]!.mp4.write(fragment(false));
    await settle();
    const late = new FakeViewer();
    relay.attach(id, late);
    encoders[0]!.mp4.write(fragment(false));
    encoders[0]!.mp4.write(fragment(true));
    await settle();
    expect(encoders).toHaveLength(1);
    expect(late.kinds).toEqual(['init', 'key']);
    expect(first.kinds).toEqual(['init', 'key', 'delta', 'delta', 'key']);
    expect(store.get(id)?.state.video).toMatchObject({ state: 'live', viewers: 2 });
  });

  it('stops after the last viewer leaves and a grace period, not before', async () => {
    const a = relay.attach(id, new FakeViewer());
    const b = relay.attach(id, new FakeViewer());
    await settle();
    await goLive();
    if (!a.ok || !b.ok) throw new Error('refused');
    a.detach();
    b.detach();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(encoders[0]!.killed).toBe(false);
    // Someone comes back within the grace period: the same encode carries on.
    const c = relay.attach(id, new FakeViewer());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(encoders[0]!.killed).toBe(false);
    if (c.ok) c.detach();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(encoders[0]!.killed).toBe(true);
    expect(store.get(id)?.state.video).toMatchObject({ state: 'idle', viewers: 0 });
    expect(relay.activeCount).toBe(0);
  });

  it('refuses viewers over the source cap and the server-wide caps', async () => {
    declare(2);
    expect(relay.attach(id, new FakeViewer()).ok).toBe(true);
    expect(relay.attach(id, new FakeViewer()).ok).toBe(true);
    expect(relay.attach(id, new FakeViewer())).toMatchObject({ ok: false, reason: 'viewer-limit' });

    makeRelay({ limits: { maxViewers: 1, maxStreams: 1 } });
    declare(5);
    store.setDeviceStatus('cam2', 'ok');
    store.setDeviceEntities('cam2', [
      {
        key: 'video',
        name: 'Two',
        capabilities: { video: { mode: 'h264', width: 640, height: 360, fps: 15 } },
      },
    ]);
    expect(relay.attach(id, new FakeViewer()).ok).toBe(true);
    expect(relay.attach(id, new FakeViewer())).toMatchObject({ ok: false, reason: 'viewer-limit' });
    makeRelay({ limits: { maxViewers: 10, maxStreams: 1 } });
    expect(relay.attach(id, new FakeViewer()).ok).toBe(true);
    expect(relay.attach(store.entityId('cam2', 'video'), new FakeViewer())).toMatchObject({
      ok: false,
      reason: 'stream-limit',
    });
  });

  it('refuses unknown and offline entities', () => {
    expect(relay.attach('s/r/cam1/nope', new FakeViewer())).toMatchObject({ reason: 'not-found' });
    store.setDeviceStatus(DEVICE, 'disconnected', 'Cam Link was unplugged');
    expect(relay.attach(id, new FakeViewer())).toEqual({
      ok: false,
      reason: 'unavailable',
      message: 'Cam Link was unplugged',
    });
  });

  it('skips a slow viewer ahead to the next keyframe instead of queueing', async () => {
    const slow = new FakeViewer();
    const fast = new FakeViewer();
    relay.attach(id, slow);
    relay.attach(id, fast);
    await settle();
    await goLive();
    slow.bufferedAmount = 10 * 1024 * 1024;
    encoders[0]!.mp4.write(fragment(false));
    encoders[0]!.mp4.write(fragment(false));
    await settle();
    // Caught up, but mid-GOP: it waits for the keyframe.
    slow.bufferedAmount = 0;
    encoders[0]!.mp4.write(fragment(false));
    encoders[0]!.mp4.write(fragment(true));
    encoders[0]!.mp4.write(fragment(false));
    await settle();
    expect(slow.kinds).toEqual(['init', 'key', 'key', 'delta']);
    expect(fast.kinds).toEqual(['init', 'key', 'delta', 'delta', 'delta', 'key', 'delta']);
  });

  it('restarts ffmpeg with backoff when it dies, and says why meanwhile', async () => {
    const viewer = new FakeViewer();
    relay.attach(id, viewer);
    await settle();
    await goLive();
    encoders[0]!.die(1, 'Could not find video device with name [Cam] among source devices');
    await settle();
    expect(store.get(id)?.state.video).toMatchObject({
      state: 'error',
      reason: 'The capture device is not connected or stopped answering',
    });
    expect(viewer.texts.at(-1)).toEqual({
      type: 'status',
      state: 'error',
      reason: 'The capture device is not connected or stopped answering',
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(encoders).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(encoders).toHaveLength(2);
    // The second dies before sending anything: the wait doubles.
    encoders[1]!.die(1, 'boom');
    await settle();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(encoders).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(encoders).toHaveLength(3);
    // The new encode's init segment resets the viewer.
    await goLive(encoders[2]);
    expect(viewer.kinds).toEqual(['init', 'key', 'init', 'key']);
    expect(viewer.texts.filter((t) => t.type === 'start')).toHaveLength(2);
  });

  it('marks the source stale when pictures stop, and restarts ffmpeg if they stay stopped', async () => {
    makeRelay({ staleMs: 3_000, stallMs: 10_000 });
    const viewer = new FakeViewer();
    relay.attach(id, viewer);
    await settle();
    await goLive();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(store.get(id)?.state.video?.state).toBe('stale');
    await vi.advanceTimersByTimeAsync(7_000);
    expect(encoders[0]!.killed).toBe(true);
    await settle();
    expect(store.get(id)?.state.video).toMatchObject({
      state: 'error',
      reason: expect.stringMatching(/No pictures/),
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(encoders).toHaveLength(2);
  });

  it('falls back to libx264 when a hardware encoder fails to start', async () => {
    source = { ...SOURCE, encoder: 'h264_nvenc' };
    relay.attach(id, new FakeViewer());
    await settle();
    expect(encoders[0]!.encoder).toBe('h264_nvenc');
    encoders[0]!.die(1, 'Cannot load nvcuda.dll', 'Error while opening encoder');
    await settle();
    expect(encoders).toHaveLength(2);
    expect(encoders[1]!.encoder).toBe('libx264');
  });

  it('sends JPEG stills to viewers that ask for them, and serves snapshots', async () => {
    const stills = new FakeViewer('jpeg');
    relay.attach(id, stills);
    await settle();
    await goLive();
    encoders[0]!.jpeg.write(jpeg(1));
    await settle();
    expect(stills.kinds).toEqual(['jpeg']);
    expect(stills.texts.find((t) => t.type === 'start')).toMatchObject({
      format: 'jpeg',
      mode: 'h264',
    });
    // A fresh still is served at once.
    const snap = await relay.snapshot(id);
    expect(snap).toMatchObject({ ok: true });
    if (snap.ok) expect(snap.data[2]).toBe(1);
  });

  it('starts a source for a snapshot and stops it again afterwards', async () => {
    const pending = relay.snapshot(id);
    await settle();
    expect(encoders).toHaveLength(1);
    encoders[0]!.jpeg.write(jpeg(7));
    const snap = await pending;
    expect(snap.ok && snap.data[2]).toBe(7);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(encoders[0]!.killed).toBe(true);
  });

  it('keeps viewers through a device outage and restarts when it is back', async () => {
    const viewer = new FakeViewer();
    relay.attach(id, viewer);
    await settle();
    await goLive();
    store.setDeviceStatus(DEVICE, 'disconnected', 'Unplugged');
    expect(encoders[0]!.killed).toBe(true);
    expect(viewer.texts.at(-1)).toEqual({ type: 'status', state: 'error', reason: 'Unplugged' });
    expect(viewer.closed).toBeUndefined();
    store.setDeviceStatus(DEVICE, 'ok');
    await settle();
    expect(encoders).toHaveLength(2);
  });

  it('restarts with new settings, and closes viewers when the entity goes', async () => {
    const viewer = new FakeViewer();
    relay.attach(id, viewer);
    await settle();
    await goLive();
    declare(3, 'jpeg');
    await settle();
    expect(encoders[0]!.killed).toBe(true);
    expect(encoders).toHaveLength(2);
    store.setDeviceEntities(DEVICE, []);
    expect(viewer.closed?.code).toBe(4404);
    expect(encoders[1]!.killed).toBe(true);
  });
});
