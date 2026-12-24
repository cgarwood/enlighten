import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoSource, validateConfig, type DriverInstance } from '@enlighten/core';
import type { FfmpegProbe } from '@enlighten/driver-kit';
import { recordingContext } from '@enlighten/driver-kit/testing';
import { createVideoCaptureDriver, VIDEO_ENTITY, type VideoCaptureOptions } from '../src/index.ts';

const OK: FfmpegProbe = {
  ok: true,
  command: 'ffmpeg',
  version: { text: '7.1', major: 7, minor: 1 },
};
const LISTING = `[in#0 @ 0001] "Cam Link 4K" (video)
[in#0 @ 0001] "Microphone (Cam Link 4K)" (audio)`;

function setup(options: Partial<VideoCaptureOptions> = {}) {
  let listing = LISTING;
  const driver = createVideoCaptureDriver({
    platform: 'win32',
    probe: async () => OK,
    run: async () => listing,
    presenceCheckMs: 1_000,
    ...options,
  });
  const { ctx, record } = recordingContext();
  const instance: DriverInstance = driver.create(ctx);
  return { instance, record, unplug: () => (listing = '') };
}

let instance: DriverInstance | undefined;
afterEach(async () => {
  await instance?.destroy();
  vi.useRealTimers();
});

describe('video capture driver', () => {
  it('offers the devices it finds and the test pattern in its settings form', async () => {
    const t = setup();
    instance = t.instance;
    const fields = await t.instance.getConfigFields!();
    const source = fields.find((f) => f.id === 'source');
    expect(source).toMatchObject({
      type: 'dropdown',
      default: 'dshow:Cam Link 4K',
      choices: [
        { id: 'test-pattern', label: 'Test pattern (no camera needed)' },
        { id: 'dshow:Cam Link 4K', label: 'Cam Link 4K' },
      ],
    });
    // The defaults make a valid device.
    expect(validateConfig(fields, {}).ok).toBe(true);
  });

  it('says plainly when ffmpeg is missing, in the form and as the device status', async () => {
    const missing: FfmpegProbe = { ok: false, command: 'ffmpeg', reason: 'ffmpeg was not found.' };
    const t = setup({ probe: async () => missing });
    instance = t.instance;
    const fields = await t.instance.getConfigFields!();
    expect(fields[0]).toMatchObject({ type: 'static-text', value: 'ffmpeg was not found.' });
    await expect(t.instance.init({ source: 'test-pattern' }, {})).rejects.toThrow('not found');
    expect(t.record.statuses).toEqual(['bad_config: ffmpeg was not found.']);
    expect(t.record.entities).toEqual([]);
  });

  it('declares one video entity and describes its source for the server', async () => {
    const t = setup();
    instance = t.instance;
    await t.instance.init(
      {
        source: 'dshow:Cam Link 4K',
        resolution: '854x480',
        fps: 10,
        bitrate: 700,
        maxViewers: 3,
        encoder: 'h264_qsv',
      },
      {},
    );
    expect(t.record.entities).toEqual([
      {
        key: VIDEO_ENTITY,
        name: 'Cam Link 4K',
        capabilities: {
          video: {
            mode: 'h264',
            width: 854,
            height: 480,
            fps: 10,
            maxViewers: 3,
            source: 'Cam Link 4K',
          },
        },
      },
    ]);
    const source = await t.instance.videoSource!(VIDEO_ENTITY);
    expect(VideoSource.parse(source)).toEqual({
      input: ['-f', 'dshow', '-rtbufsize', '64M', '-i', 'video=Cam Link 4K'],
      label: 'Cam Link 4K',
      mode: 'h264',
      width: 854,
      height: 480,
      fps: 10,
      bitrateKbps: 700,
      encoder: 'h264_qsv',
      maxViewers: 3,
    });
    await expect(t.instance.videoSource!('other')).rejects.toThrow('No video');
  });

  it('won’t connect to a device that is not plugged in, and notices one being unplugged', async () => {
    vi.useFakeTimers();
    const t = setup();
    instance = t.instance;
    await expect(t.instance.init({ source: 'dshow:Elgato HD60' }, {})).rejects.toThrow(
      'Elgato HD60 is not connected',
    );
    await t.instance.destroy();
    await t.instance.init({ source: 'dshow:Cam Link 4K' }, {});
    t.unplug();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.record.lost).toEqual(['Cam Link 4K was unplugged']);
    // A configured device that is unplugged stays in the form's list.
    const source = (await t.instance.getConfigFields!()).find((f) => f.id === 'source');
    expect(source).toMatchObject({
      choices: expect.arrayContaining([
        { id: 'dshow:Cam Link 4K', label: 'Cam Link 4K (not connected)' },
      ]),
    });
  });

  it('needs no device for the test pattern', async () => {
    const t = setup({
      run: async () => {
        throw new Error('should not list devices');
      },
    });
    instance = t.instance;
    await t.instance.init({ source: 'test-pattern', mode: 'jpeg', fps: 2 }, {});
    const source = await t.instance.videoSource!(VIDEO_ENTITY);
    expect(source).toMatchObject({
      mode: 'jpeg',
      fps: 2,
      input: ['-re', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=2'],
    });
  });
});
