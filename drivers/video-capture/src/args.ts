/**
 * ffmpeg's input options for each kind of source. The server adds the output side (scaling,
 * encoding, fragmenting), the same for every source.
 */
import { parseSource } from './devices.ts';

export interface CaptureOptions {
  /** What panels receive; the test pattern is drawn at this size. */
  width: number;
  height: number;
  fps: number;
  /** Ask the device for this size, `WIDTHxHEIGHT`; blank leaves the device's default. */
  captureSize?: string;
  /** Ask the device for this frame rate; 0 leaves the device's default. */
  captureFps?: number;
}

/** ffmpeg input options for a source, ending with `-i` and the input. */
export function inputArgs(source: string, options: CaptureOptions): string[] {
  const parsed = parseSource(source);
  const size = options.captureSize ? ['-video_size', options.captureSize] : [];
  const rate = options.captureFps ? ['-framerate', String(options.captureFps)] : [];
  switch (parsed.kind) {
    case 'test-pattern':
      // `-re` paces the generator in real time, as a camera would be.
      return [
        '-re',
        '-f',
        'lavfi',
        '-i',
        `testsrc=size=${options.width}x${options.height}:rate=${options.fps}`,
      ];
    case 'dshow':
      // DirectShow's default real-time buffer (3 MB) overflows on HD capture cards.
      return ['-f', 'dshow', '-rtbufsize', '64M', ...size, ...rate, '-i', `video=${parsed.device}`];
    case 'avfoundation':
      // AVFoundation refuses its default 29.97 fps on many cameras; 30 is widely accepted.
      return [
        '-f',
        'avfoundation',
        ...size,
        ...(rate.length > 0 ? rate : ['-framerate', '30']),
        '-i',
        `${parsed.device}:none`,
      ];
    case 'v4l2':
      return ['-f', 'v4l2', ...size, ...rate, '-i', parsed.device];
    case 'unknown':
      throw new Error(`Unknown source "${parsed.text}"`);
  }
}
