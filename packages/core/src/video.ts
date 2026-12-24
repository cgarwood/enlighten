/**
 * Live video: what a driver tells the server about a source, and what the stream endpoint says
 * to panels. See docs/protocol.md ("Live video") and docs/driver-interface.md (`video`).
 *
 * A driver with `video` entities only describes each source (`DriverInstance.videoSource`): how
 * ffmpeg opens it and how to encode it. The server runs ffmpeg, one process per source however
 * many panels watch, and sends the pictures to panels over a WebSocket of their own, so video
 * never shares the state connection.
 */
import { z } from 'zod';
import { VideoModes, type VideoMode, type VideoStateValue } from './capabilities.ts';

/** H.264 encoders the server knows how to drive. `libx264` is software and always the fallback. */
export const VideoEncoders = [
  'libx264',
  'h264_qsv',
  'h264_nvenc',
  'h264_videotoolbox',
  'h264_vaapi',
] as const;
export type VideoEncoder = (typeof VideoEncoders)[number];

/** How to open and encode one source, as a driver's `videoSource` returns it. */
export const VideoSource = z.strictObject({
  /**
   * ffmpeg's input options, ending with `-i` and what to open, e.g.
   * `["-f", "dshow", "-i", "video=USB Capture HDMI"]`. Output options are the server's.
   */
  input: z
    .array(z.string().max(2_000))
    .min(2)
    .max(40)
    .refine((args) => args.filter((a) => a === '-i').length === 1, 'needs exactly one -i')
    .refine((args) => args.at(-2) === '-i', 'must end with -i and the input'),
  /** What it shows, for logs and the widget, e.g. "USB Capture HDMI". */
  label: z.string().max(200),
  mode: z.enum(VideoModes),
  width: z.number().int().min(16).max(3840),
  height: z.number().int().min(16).max(2160),
  fps: z.number().min(0.1).max(60),
  /** H.264 bitrate. */
  bitrateKbps: z.number().int().min(50).max(20_000),
  encoder: z.enum(VideoEncoders),
  /** Panels that may watch at once. */
  maxViewers: z.number().int().min(1).max(100),
  /** Stills per second in `h264` mode, for snapshots and panels that can't play H.264. Default 1. */
  jpegFps: z.number().min(0.1).max(30).optional(),
});
export type VideoSource = z.infer<typeof VideoSource>;

/** The format a panel asks for: H.264 for Media Source, or JPEG stills. */
export type VideoFormat = 'h264' | 'jpeg';

/** The WebSocket a panel opens to watch a `video` entity: `?format=h264` or `?format=jpeg`. */
export function videoStreamPath(entityId: string, format: VideoFormat): string {
  return `/api/video/${encodeURIComponent(entityId)}/stream?format=${format}`;
}

/** The latest still of a `video` entity, as `image/jpeg`. Starts the source if it isn't running. */
export function videoSnapshotPath(entityId: string): string {
  return `/api/video/${encodeURIComponent(entityId)}/snapshot`;
}

/** Why the server would not stream to a panel. */
export const VideoRefusals = ['not-found', 'unavailable', 'viewer-limit', 'stream-limit'] as const;
export type VideoRefusal = (typeof VideoRefusals)[number];

/** Close codes of the stream socket, beside 4401 (sign in first). */
export const VIDEO_CLOSE = {
  'not-found': 4404,
  unavailable: 4503,
  'viewer-limit': 4429,
  'stream-limit': 4429,
} as const satisfies Record<VideoRefusal, number>;

/**
 * Text messages on the stream socket, from the server. Pictures are binary messages: in `h264`,
 * the init segment right after each `start`, then media fragments from a keyframe on; in `jpeg`,
 * one whole JPEG each.
 */
export type VideoStreamMessage =
  /**
   * A (new) encode begins: reset the player. `mime` is what to give `addSourceBuffer`, e.g.
   * `video/mp4; codecs="avc1.4d401e"`.
   */
  | {
      type: 'start';
      format: VideoFormat;
      mode: VideoMode;
      mime?: string;
      width: number;
      height: number;
      fps: number;
    }
  /** The source's state changed; `reason` when it is `error`. */
  | { type: 'status'; state: VideoStateValue; reason?: string }
  /** Sent before the server closes the socket instead of streaming. */
  | { type: 'refused'; reason: VideoRefusal; message: string };
