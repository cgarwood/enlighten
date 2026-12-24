/**
 * The ffmpeg command for one source: the driver's input options, then one filter graph that
 * scales the picture once and feeds two outputs:
 *
 * - `pipe:1`: low-latency H.264 as fragmented MP4 (only in `h264` mode), a keyframe every second
 *   and a fragment about every 200 ms, so a panel can start within a second;
 * - `pipe:3`: JPEG stills, for snapshots and panels without Media Source (every frame in `jpeg`
 *   mode, `jpegFps` a second otherwise).
 */
import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { VideoEncoder, VideoSource } from '@enlighten/core';

/** One running ffmpeg, as the relay sees it; a fake in tests. */
export interface EncoderProcess {
  /** Fragmented MP4, or null in `jpeg` mode. */
  readonly mp4: Readable | null;
  readonly jpeg: Readable;
  readonly stderr: Readable;
  kill(): void;
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  /** The process couldn't be started at all, e.g. the ffmpeg path is wrong. */
  onError(listener: (error: Error) => void): void;
}

export type StartEncoder = (
  command: string,
  args: string[],
  mode: VideoSource['mode'],
) => EncoderProcess;

/** The options an encoder needs for low-latency, panel-friendly H.264. */
function encoderOptions(encoder: VideoEncoder, source: VideoSource): string[] {
  const gop = String(Math.max(1, Math.round(source.fps)));
  const rate = [
    '-b:v',
    `${source.bitrateKbps}k`,
    '-maxrate',
    `${source.bitrateKbps}k`,
    '-bufsize',
    `${source.bitrateKbps}k`,
  ];
  // A keyframe every second and no B-frames, whatever the encoder.
  const gopOptions = ['-g', gop, '-bf', '0'];
  switch (encoder) {
    case 'libx264':
      return [
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-tune',
        'zerolatency',
        '-profile:v',
        'main',
        '-pix_fmt',
        'yuv420p',
        ...gopOptions,
        '-keyint_min',
        gop,
        '-sc_threshold',
        '0',
        ...rate,
      ];
    case 'h264_nvenc':
      return [
        '-c:v',
        'h264_nvenc',
        '-preset',
        'p2',
        '-tune',
        'll',
        '-profile:v',
        'main',
        '-pix_fmt',
        'yuv420p',
        ...gopOptions,
        ...rate,
      ];
    case 'h264_qsv':
      return [
        '-c:v',
        'h264_qsv',
        '-preset',
        'veryfast',
        '-profile:v',
        'main',
        '-low_power',
        '0',
        ...gopOptions,
        ...rate,
      ];
    case 'h264_videotoolbox':
      return [
        '-c:v',
        'h264_videotoolbox',
        '-realtime',
        '1',
        '-profile:v',
        'main',
        '-pix_fmt',
        'yuv420p',
        ...gopOptions,
        ...rate,
      ];
    case 'h264_vaapi':
      return ['-c:v', 'h264_vaapi', '-profile:v', 'main', ...gopOptions, ...rate];
  }
}

/** The VA-API render node; the first one is the usual choice. */
const VAAPI_DEVICE = '/dev/dri/renderD128';

/** Every argument after `ffmpeg` for a source, with `encoder` in place of the source's choice. */
export function encodeArgs(source: VideoSource, encoder: VideoEncoder = source.encoder): string[] {
  const { width, height, fps } = source;
  const h264 = source.mode === 'h264';
  const jpegFps = h264 ? (source.jpegFps ?? 1) : fps;
  // Fit the picture into the box, keeping its shape, then pad it out.
  const fit =
    `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}`;
  const upload = encoder === 'h264_vaapi' ? ',format=nv12,hwupload' : ',format=yuv420p';
  const graph = h264
    ? `[0:v]${fit},split=2[v][j];[v]null${upload}[vout];[j]fps=${jpegFps}[jout]`
    : `[0:v]${fit}[jout]`;
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    ...(encoder === 'h264_vaapi' && h264 ? ['-vaapi_device', VAAPI_DEVICE] : []),
    // Read the device as fast as it delivers, without waiting to analyse it.
    '-fflags',
    'nobuffer',
    ...source.input,
    '-filter_complex',
    graph,
    ...(h264
      ? [
          '-map',
          '[vout]',
          '-an',
          ...encoderOptions(encoder, source),
          '-f',
          'mp4',
          '-movflags',
          'frag_keyframe+empty_moov+default_base_moof',
          '-frag_duration',
          '200000',
          '-flush_packets',
          '1',
          'pipe:1',
        ]
      : []),
    '-map',
    '[jout]',
    '-an',
    '-c:v',
    'mjpeg',
    '-q:v',
    '5',
    '-f',
    'image2pipe',
    'pipe:3',
  ];
}

/** Start ffmpeg with its outputs on pipes. */
export const startEncoder: StartEncoder = (command, args, mode) => {
  const child = spawn(command, args, {
    stdio: ['ignore', mode === 'h264' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  return {
    mp4: mode === 'h264' ? child.stdout : null,
    jpeg: child.stdio[3] as Readable,
    stderr: child.stderr!,
    kill: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    },
    onExit: (listener) => child.once('exit', listener),
    onError: (listener) => child.once('error', listener),
  };
};

/**
 * Why ffmpeg stopped, in words for a panel, from the last lines it printed. A capture device that
 * vanished says so plainly.
 */
export function explainExit(lines: string[], code: number | null): string {
  const text = lines.join('\n');
  if (
    /Could not find video device|Video device not found|No such file or directory|No such device|I\/O error|Could not run graph|device (was )?(removed|disconnected)/i.test(
      text,
    )
  ) {
    return 'The capture device is not connected or stopped answering';
  }
  if (/Device or resource busy|Could not set video options|already in use/i.test(text)) {
    return 'The capture device is in use by another program, or doesn’t accept these settings';
  }
  if (
    /Unknown encoder|Encoder not found|Error while opening encoder|No device available/i.test(text)
  ) {
    return 'The encoder could not be started';
  }
  const last = lines.filter((l) => l.trim()).at(-1);
  if (last) return `ffmpeg stopped: ${last.trim().slice(0, 300)}`;
  return code === null ? 'ffmpeg was stopped' : `ffmpeg stopped (exit code ${code})`;
}
