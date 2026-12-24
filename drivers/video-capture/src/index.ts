/**
 * Video capture driver: one device per camera or capture card plugged into the server (or
 * ffmpeg's test pattern), with one entity, `video`, that panels watch with the video widget.
 *
 * The driver finds devices, offers them in the settings form and checks that the configured one
 * is still plugged in. It never touches the pictures: the server runs ffmpeg itself, one encode
 * per source shared by every panel, and asks `videoSource` how to open the device. An unplugged
 * device is a lost connection, so the device shows why and the host retries with backoff.
 */
import {
  DriverError,
  VideoEncoders,
  defineDriver,
  type ConfigField,
  type DeviceConfig,
  type DriverContext,
  type DriverInstance,
  type VideoEncoder,
  type VideoMode,
  type VideoSource,
} from '@enlighten/core';
import { ffmpegCommand, messageOf, probeFfmpeg, type FfmpegProbe } from '@enlighten/driver-kit';
import { inputArgs } from './args.ts';
import {
  isSourcePresent,
  listCaptureDevices,
  parseSource,
  runFfmpeg,
  TEST_PATTERN,
  type RunFfmpeg,
} from './devices.ts';
import { RESOLUTIONS, settingsFields } from './fields.ts';
import { manifest } from './manifest.ts';

export { manifest };

/** The one entity's key: references are `<device>/video`. */
export const VIDEO_ENTITY = 'video';

export interface VideoCaptureOptions {
  /** How often to check that the device is still plugged in. */
  presenceCheckMs?: number;
  platform?: NodeJS.Platform;
  run?: RunFfmpeg;
  probe?: (command: string) => Promise<FfmpegProbe>;
  env?: NodeJS.ProcessEnv;
}

interface Settings {
  source: string;
  mode: VideoMode;
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  maxViewers: number;
  encoder: VideoEncoder;
  captureSize: string;
  captureFps: number;
}

const num = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

export function settingsOf(config: DeviceConfig): Settings {
  const resolution = (RESOLUTIONS as readonly string[]).includes(String(config.resolution))
    ? String(config.resolution)
    : '640x360';
  const [width, height] = resolution.split('x').map(Number) as [number, number];
  const encoder = (VideoEncoders as readonly string[]).includes(String(config.encoder))
    ? (config.encoder as VideoEncoder)
    : 'libx264';
  return {
    source: String(config.source || TEST_PATTERN),
    mode: config.mode === 'jpeg' ? 'jpeg' : 'h264',
    width,
    height,
    fps: Math.min(30, Math.max(0.2, num(config.fps, 15))),
    bitrateKbps: Math.round(Math.min(8000, Math.max(100, num(config.bitrate, 600)))),
    maxViewers: Math.round(Math.min(50, Math.max(1, num(config.maxViewers, 6)))),
    encoder,
    captureSize: typeof config.captureSize === 'string' ? config.captureSize.trim() : '',
    captureFps: Math.max(0, num(config.captureFps, 0)),
  };
}

/** What the source shows, for the entity's name and logs. */
function labelOf(source: string): string {
  const parsed = parseSource(source);
  if (parsed.kind === 'test-pattern') return 'Test pattern';
  if (parsed.kind === 'unknown') return parsed.text;
  return parsed.device;
}

class VideoCaptureDriver implements DriverInstance {
  readonly #ctx: DriverContext;
  readonly #options: VideoCaptureOptions;
  #settings: Settings | undefined;
  #command = 'ffmpeg';
  #timer: NodeJS.Timeout | undefined;
  #checking = false;

  constructor(ctx: DriverContext, options: VideoCaptureOptions) {
    this.#ctx = ctx;
    this.#options = options;
  }

  get #platform() {
    return this.#options.platform ?? process.platform;
  }

  #probe(): Promise<FfmpegProbe> {
    const command = ffmpegCommand(this.#options.env);
    return (this.#options.probe ?? probeFfmpeg)(command);
  }

  async getConfigFields(): Promise<ConfigField[]> {
    const probe = await this.#probe();
    if (!probe.ok) return settingsFields([], probe.reason, this.#settings?.source);
    try {
      const devices = await listCaptureDevices(
        probe.command,
        this.#platform,
        this.#options.run ?? runFfmpeg,
      );
      return settingsFields(devices, undefined, this.#settings?.source);
    } catch (error) {
      return settingsFields(
        [],
        `Couldn't list devices: ${messageOf(error)}`,
        this.#settings?.source,
      );
    }
  }

  async init(config: DeviceConfig): Promise<void> {
    const settings = settingsOf(config);
    this.#settings = settings;
    const probe = await this.#probe();
    if (!probe.ok) {
      this.#ctx.updateStatus('bad_config', probe.reason);
      throw new Error(probe.reason);
    }
    this.#command = probe.command;
    if (parseSource(settings.source).kind === 'unknown') {
      this.#ctx.updateStatus('bad_config', 'Choose a source');
      throw new Error(`Unknown source "${settings.source}"`);
    }
    if (!(await this.#present())) {
      throw new Error(`${labelOf(settings.source)} is not connected`);
    }
    this.#ctx.log('info', `Using ffmpeg ${probe.version.text} (${probe.command})`);
    this.#ctx.setEntities([
      {
        key: VIDEO_ENTITY,
        name: labelOf(settings.source),
        capabilities: {
          video: {
            mode: settings.mode,
            width: settings.width,
            height: settings.height,
            fps: settings.fps,
            maxViewers: settings.maxViewers,
            source: labelOf(settings.source),
          },
        },
      },
    ]);
    if (settings.source !== TEST_PATTERN) {
      this.#timer = setInterval(() => void this.#check(), this.#options.presenceCheckMs ?? 15_000);
    }
  }

  #present(): Promise<boolean> {
    return isSourcePresent(
      this.#settings!.source,
      this.#command,
      this.#platform,
      this.#options.run ?? runFfmpeg,
    ).catch(() => false);
  }

  async #check(): Promise<void> {
    if (this.#checking || !this.#settings) return;
    this.#checking = true;
    try {
      if (!(await this.#present())) {
        this.#ctx.connectionLost(`${labelOf(this.#settings.source)} was unplugged`);
      }
    } finally {
      this.#checking = false;
    }
  }

  async videoSource(entityKey: string): Promise<VideoSource> {
    const settings = this.#settings;
    if (!settings || entityKey !== VIDEO_ENTITY) {
      throw new DriverError('unknown_entity', `No video "${entityKey}"`);
    }
    return {
      input: inputArgs(settings.source, {
        width: settings.width,
        height: settings.height,
        fps: settings.fps,
        ...(settings.captureSize ? { captureSize: settings.captureSize } : {}),
        ...(settings.captureFps ? { captureFps: settings.captureFps } : {}),
      }),
      label: labelOf(settings.source),
      mode: settings.mode,
      width: settings.width,
      height: settings.height,
      fps: settings.fps,
      bitrateKbps: settings.bitrateKbps,
      encoder: settings.encoder,
      maxViewers: settings.maxViewers,
    };
  }

  async handleCommand(): Promise<void> {
    throw new DriverError('unsupported', 'Video has no commands');
  }

  async destroy(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}

/** The driver, with options for tests. */
export function createVideoCaptureDriver(options: VideoCaptureOptions = {}) {
  return defineDriver({
    manifest,
    create: (ctx) => new VideoCaptureDriver(ctx, options),
  });
}

export default createVideoCaptureDriver();
