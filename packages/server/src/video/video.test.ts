import { describe, expect, it } from 'vitest';
import type { VideoSource } from '@enlighten/core';
import { fragment, initSegment, jpeg } from '../../test/fixtures/mp4.ts';
import { encodeArgs, explainExit } from './encoder.ts';
import { codecOf, Fmp4Segmenter, startsWithKeyframe } from './fmp4.ts';
import { JpegSplitter } from './jpeg.ts';

describe('Fmp4Segmenter', () => {
  it('finds the init segment, its codec and keyframe fragments, across any chunking', () => {
    const stream = Buffer.concat([
      initSegment(),
      fragment(true),
      fragment(false),
      fragment(false),
      fragment(true),
    ]);
    for (const size of [1, 7, 64, stream.length]) {
      const segmenter = new Fmp4Segmenter();
      const out = [];
      for (let at = 0; at < stream.length; at += size) {
        out.push(...segmenter.push(stream.subarray(at, at + size)));
      }
      expect(out.map((s) => (s.kind === 'init' ? `init ${s.codec}` : s.keyframe))).toEqual([
        'init avc1.4d401e',
        true,
        false,
        false,
        true,
      ]);
      // The init segment keeps ftyp in front of moov.
      expect(out[0]!.data.toString('latin1', 4, 8)).toBe('ftyp');
    }
  });

  it('refuses a broken stream rather than buffering it', () => {
    const bad = Buffer.alloc(8);
    bad.writeUInt32BE(3, 0);
    bad.write('moof', 4, 'latin1');
    expect(() => new Fmp4Segmenter().push(bad)).toThrow(/Broken MP4/);
  });

  it('reads codec strings and sync flags', () => {
    const init = initSegment(0x42, 0xc0, 0x1f);
    expect(codecOf(init.subarray(init.indexOf('moov', 0, 'latin1') - 4))).toBe('avc1.42c01f');
    const key = fragment(true);
    expect(startsWithKeyframe(key.subarray(0, key.readUInt32BE(0)))).toBe(true);
    const delta = fragment(false);
    const moof = delta.subarray(0, delta.readUInt32BE(0));
    expect(startsWithKeyframe(moof, 0x0101_0000)).toBe(false);
    // Without any flags at all it can't be a place to start.
    expect(startsWithKeyframe(moof)).toBe(false);
    // A trex default that says sync makes it one.
    expect(startsWithKeyframe(moof, 0x0200_0000)).toBe(true);
  });
});

describe('JpegSplitter', () => {
  it('cuts whole pictures out of the stream, whatever the chunks', () => {
    const stream = Buffer.concat([jpeg(1), jpeg(2, 40), jpeg(3)]);
    for (const size of [1, 5, stream.length]) {
      const splitter = new JpegSplitter();
      const frames: Buffer[] = [];
      for (let at = 0; at < stream.length; at += size) {
        frames.push(...splitter.push(stream.subarray(at, at + size)));
      }
      expect(frames.map((f) => [f.length, f[2]])).toEqual([
        [20, 1],
        [44, 2],
        [20, 3],
      ]);
    }
  });
});

const source = (over: Partial<VideoSource> = {}): VideoSource => ({
  input: ['-f', 'dshow', '-i', 'video=Cam Link 4K'],
  label: 'Cam Link 4K',
  mode: 'h264',
  width: 640,
  height: 360,
  fps: 15,
  bitrateKbps: 600,
  encoder: 'libx264',
  maxViewers: 4,
  ...over,
});

describe('encodeArgs', () => {
  it('encodes low-latency H.264 to fragmented MP4 on pipe 1 and JPEG stills on pipe 3', () => {
    const args = encodeArgs(source());
    const joined = args.join(' ');
    expect(joined).toContain('-f dshow -i video=Cam Link 4K -filter_complex');
    expect(joined).toContain('-c:v libx264 -preset veryfast -tune zerolatency -profile:v main');
    expect(joined).toContain('-g 15 -bf 0 -keyint_min 15 -sc_threshold 0 -b:v 600k');
    expect(joined).toContain('-movflags frag_keyframe+empty_moov+default_base_moof');
    expect(args.at(-1)).toBe('pipe:3');
    expect(args).toContain('pipe:1');
    expect(args).toContain('-an');
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    expect(graph).toBe(
      '[0:v]scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=15,split=2[v][j];[v]null,format=yuv420p[vout];[j]fps=1[jout]',
    );
    // Nothing interactive, nothing chatty.
    expect(args.slice(0, 4)).toEqual(['-hide_banner', '-loglevel', 'error', '-nostdin']);
  });

  it('sends only stills in jpeg mode, at the source frame rate', () => {
    const args = encodeArgs(source({ mode: 'jpeg', fps: 2 }));
    expect(args).not.toContain('pipe:1');
    expect(args).not.toContain('libx264');
    expect(args[args.indexOf('-filter_complex') + 1]).toMatch(/fps=2\[jout\]$/);
  });

  it('drives each hardware encoder, uploading frames for VA-API', () => {
    expect(encodeArgs(source({ encoder: 'h264_nvenc' }))).toContain('h264_nvenc');
    expect(encodeArgs(source({ encoder: 'h264_qsv' }))).toContain('h264_qsv');
    expect(encodeArgs(source({ encoder: 'h264_videotoolbox' })).join(' ')).toContain(
      'h264_videotoolbox -realtime 1',
    );
    const vaapi = encodeArgs(source({ encoder: 'h264_vaapi' }));
    expect(vaapi.join(' ')).toContain(
      '-vaapi_device /dev/dri/renderD128 -fflags nobuffer -f dshow',
    );
    expect(vaapi[vaapi.indexOf('-filter_complex') + 1]).toContain('format=nv12,hwupload[vout]');
    // The fallback replaces the source's choice.
    expect(encodeArgs(source({ encoder: 'h264_nvenc' }), 'libx264')).not.toContain('h264_nvenc');
  });
});

describe('explainExit', () => {
  it('says plainly when the capture device is gone', () => {
    expect(
      explainExit(
        [
          '[in#0 @ 0x1] Could not find video device with name [Cam Link 4K] among source devices of type video.',
        ],
        1,
      ),
    ).toBe('The capture device is not connected or stopped answering');
    expect(explainExit(['/dev/video2: No such file or directory'], 1)).toMatch(/not connected/);
    expect(
      explainExit(['[video4linux2] ioctl(VIDIOC_STREAMON): Device or resource busy'], 1),
    ).toMatch(/in use/);
    expect(explainExit(['something odd'], 1)).toBe('ffmpeg stopped: something odd');
    expect(explainExit([], 255)).toBe('ffmpeg stopped (exit code 255)');
  });
});
