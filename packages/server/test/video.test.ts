/**
 * Live video through the real server: the stream endpoint's sign-in and refusals, and, where
 * ffmpeg is installed, the test pattern encoded by real ffmpeg and sent to two viewers at once.
 */
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { videoSnapshotPath, videoStreamPath, type VideoStreamMessage } from '@enlighten/core';
import { eventually } from '@enlighten/driver-kit/testing';
import { encodeArgs, startEncoder } from '../src/video/encoder.ts';
import { Fmp4Segmenter, type Mp4Segment } from '../src/video/fmp4.ts';
import { JpegSplitter } from '../src/video/jpeg.ts';
import { Http, setUpAdmin, startServer, type RunningServer } from './helpers.ts';

const hasFfmpeg = spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0;

/** A stream socket that records what arrives. */
class Watcher {
  readonly texts: VideoStreamMessage[] = [];
  readonly binaries: Buffer[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly socket: WebSocket;

  constructor(url: string, http?: Http) {
    this.socket = new WebSocket(url, {
      headers: http?.cookies.size ? { cookie: http.cookieHeader } : {},
    });
    this.closed = new Promise((resolve) => {
      this.socket.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
    });
    this.socket.on('message', (data, isBinary) => {
      if (isBinary) this.binaries.push(data as Buffer);
      else this.texts.push(JSON.parse(data.toString()) as VideoStreamMessage);
    });
  }
}

let running: RunningServer | undefined;
afterEach(async () => {
  await running?.server.close();
  running = undefined;
});

describe('video stream endpoint', () => {
  it('needs a sign-in, and refuses what is not a video', async () => {
    running = await startServer();
    const ws = running.base.replace('http', 'ws');
    const anonymous = new Watcher(
      `${ws}${videoStreamPath('example-church/main-room/x/video', 'h264')}`,
    );
    expect((await anonymous.closed).code).toBe(4401);

    const http = new Http(running.base);
    await setUpAdmin(http);
    const missing = new Watcher(
      `${ws}${videoStreamPath('example-church/main-room/x/video', 'h264')}`,
      http,
    );
    expect((await missing.closed).code).toBe(4404);
    expect(missing.texts).toEqual([
      { type: 'refused', reason: 'not-found', message: 'There is no such video' },
    ]);
    expect((await http.get(videoSnapshotPath('example-church/main-room/x/video'))).status).toBe(
      404,
    );
  });
});

describe.skipIf(!hasFfmpeg)('with ffmpeg installed', () => {
  it('encodes the test pattern to fragmented MP4 with keyframes, and JPEG stills', async () => {
    const args = encodeArgs({
      input: ['-re', '-t', '3', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15'],
      label: 'Test pattern',
      mode: 'h264',
      width: 320,
      height: 180,
      fps: 15,
      bitrateKbps: 300,
      encoder: 'libx264',
      maxViewers: 1,
    });
    const encoder = startEncoder('ffmpeg', args, 'h264');
    const segmenter = new Fmp4Segmenter();
    const splitter = new JpegSplitter();
    const segments: Mp4Segment[] = [];
    const stills: Buffer[] = [];
    encoder.mp4!.on('data', (chunk: Buffer) => segments.push(...segmenter.push(chunk)));
    encoder.jpeg.on('data', (chunk: Buffer) => stills.push(...splitter.push(chunk)));
    const code = await new Promise<number | null>((resolve) => encoder.onExit(resolve));
    expect(code).toBe(0);
    const [init, ...fragments] = segments;
    expect(init).toMatchObject({
      kind: 'init',
      codec: expect.stringMatching(/^avc1\.4d[0-9a-f]{4}$/),
    });
    expect(fragments.length).toBeGreaterThan(5);
    const keys = fragments.filter((f) => f.kind === 'fragment' && f.keyframe).length;
    // A keyframe a second over three seconds; fragments every 200 ms between them.
    expect(keys).toBeGreaterThanOrEqual(2);
    expect(keys).toBeLessThan(fragments.length);
    expect(fragments[0]).toMatchObject({ keyframe: true });
    expect(stills.length).toBeGreaterThanOrEqual(2);
    expect(stills[0]!.subarray(0, 2).toString('hex')).toBe('ffd8');
  });

  it('streams a test-pattern device to two panels from one ffmpeg, with a cap and snapshots', async () => {
    running = await startServer({ video: { graceMs: 200 } });
    const { server, base } = running;
    const http = new Http(base);
    await setUpAdmin(http);
    const created = await http.post('/api/devices', {
      driverId: 'video-capture',
      label: 'Pattern',
      config: { source: 'test-pattern', resolution: '426x240', fps: 10, maxViewers: 2 },
    });
    expect(created.status).toBe(201);
    const id = server.state.entityId((created.body as { id: string }).id, 'video');
    await eventually(() => expect(server.state.get(id)?.availability.online).toBe(true), 10_000);

    const ws = base.replace('http', 'ws');
    const url = `${ws}${videoStreamPath(id, 'h264')}`;
    const a = new Watcher(url, http);
    const b = new Watcher(url, http);
    await eventually(() => {
      expect(a.binaries.length).toBeGreaterThan(3);
      expect(b.binaries.length).toBeGreaterThan(3);
    }, 10_000);
    expect(server.video.activeCount).toBe(1);
    for (const watcher of [a, b]) {
      expect(watcher.texts.find((t) => t.type === 'start')).toMatchObject({
        format: 'h264',
        mime: expect.stringMatching(/^video\/mp4; codecs="avc1\./),
      });
      expect(watcher.binaries[0]!.toString('latin1', 4, 8)).toBe('ftyp');
    }
    expect(server.state.get(id)?.state.video).toMatchObject({ state: 'live', viewers: 2 });

    const third = new Watcher(url, http);
    expect((await third.closed).code).toBe(4429);
    expect(third.texts[0]).toMatchObject({ type: 'refused', reason: 'viewer-limit' });

    const snapshot = await fetch(`${base}${videoSnapshotPath(id)}`, {
      headers: { cookie: http.cookieHeader },
    });
    expect(snapshot.status).toBe(200);
    expect(snapshot.headers.get('content-type')).toBe('image/jpeg');

    a.socket.close();
    b.socket.close();
    await eventually(
      () => expect(server.state.get(id)?.state.video).toMatchObject({ state: 'idle', viewers: 0 }),
      5_000,
    );
    expect(server.video.activeCount).toBe(0);
  });
});
