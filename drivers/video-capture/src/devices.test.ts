import { describe, expect, it } from 'vitest';
import { inputArgs } from './args.ts';
import {
  captureKindFor,
  listArgs,
  listCaptureDevices,
  parseAvfoundationDevices,
  parseDshowDevices,
  parseSource,
  parseV4l2Sources,
} from './devices.ts';

// ffmpeg 7+ marks each device; this is ffmpeg 9.0.1 on Windows 11.
const DSHOW_NEW = `[in#0 @ 000001b0e5625380] "Cam Link 4K" (video)
[in#0 @ 000001b0e5625380]   Alternative name "@device_pnp_\\\\?\\usb#vid_0fd9&pid_0066&mi_00#7&1d8d2c3e&0&0000#{65e8773d-8f56-11d0-a3b9-00a0c9223196}\\global"
[in#0 @ 000001b0e5625380] "OBS Virtual Camera" (none)
[in#0 @ 000001b0e5625380] "Integrated Webcam" (video)
[in#0 @ 000001b0e5625380]   Alternative name "@device_pnp_\\\\?\\usb#vid_0c45"
[in#0 @ 000001b0e5625380] "Microphone (Cam Link 4K)" (audio)
[in#0 @ 000001b0e5625380]   Alternative name "@device_cm_{33D9A762-90C8-11D0-BD43-00A0C911CE86}\\wave_{7DC1}"
Error opening input file dummy.`;

// ffmpeg 4.x lists video and audio under headings.
const DSHOW_OLD = `[dshow @ 000002298a8ba3c0] DirectShow video devices (some may be both video and audio devices)
[dshow @ 000002298a8ba3c0]  "USB Capture HDMI"
[dshow @ 000002298a8ba3c0]     Alternative name "@device_pnp_\\\\?\\usb#vid_2935"
[dshow @ 000002298a8ba3c0] DirectShow audio devices
[dshow @ 000002298a8ba3c0]  "Digital Audio Interface (USB Capture HDMI)"
[dshow @ 000002298a8ba3c0]     Alternative name "@device_cm_{33D9A762}"
dummy: Immediate exit requested`;

const AVFOUNDATION = `[AVFoundation indev @ 0x7fb4d8e04b40] AVFoundation video devices:
[AVFoundation indev @ 0x7fb4d8e04b40] [0] FaceTime HD Camera
[AVFoundation indev @ 0x7fb4d8e04b40] [1] UltraStudio Recorder 3G
[AVFoundation indev @ 0x7fb4d8e04b40] [2] Capture screen 0
[AVFoundation indev @ 0x7fb4d8e04b40] AVFoundation audio devices:
[AVFoundation indev @ 0x7fb4d8e04b40] [0] MacBook Pro Microphone
: Input/output error`;

const V4L2 = `Auto-detected sources for v4l2:
* /dev/video0 [USB3 Video: USB3 Video]
  /dev/video2 [HD Pro Webcam C920]
`;

describe('device lists', () => {
  it('reads DirectShow video devices, new and old style, without audio or alternative names', () => {
    expect(parseDshowDevices(DSHOW_NEW)).toEqual(['Cam Link 4K', 'Integrated Webcam']);
    expect(parseDshowDevices(DSHOW_OLD)).toEqual(['USB Capture HDMI']);
  });

  it('reads AVFoundation video devices, leaving out screens', () => {
    expect(parseAvfoundationDevices(AVFOUNDATION)).toEqual([
      'FaceTime HD Camera',
      'UltraStudio Recorder 3G',
    ]);
  });

  it('reads Video4Linux2 sources', () => {
    expect(parseV4l2Sources(V4L2)).toEqual([
      { source: 'v4l2:/dev/video0', name: 'USB3 Video: USB3 Video (/dev/video0)' },
      { source: 'v4l2:/dev/video2', name: 'HD Pro Webcam C920 (/dev/video2)' },
    ]);
  });

  it('asks ffmpeg the right way on each platform', async () => {
    expect(captureKindFor('win32')).toBe('dshow');
    expect(captureKindFor('darwin')).toBe('avfoundation');
    expect(captureKindFor('linux')).toBe('v4l2');
    expect(captureKindFor('aix')).toBeUndefined();
    const asked: string[][] = [];
    const run = async (_command: string, args: string[]) => {
      asked.push(args);
      return args.includes('dshow')
        ? DSHOW_NEW
        : args.includes('avfoundation')
          ? AVFOUNDATION
          : V4L2;
    };
    expect(await listCaptureDevices('ffmpeg', 'win32', run)).toEqual([
      { source: 'dshow:Cam Link 4K', name: 'Cam Link 4K' },
      { source: 'dshow:Integrated Webcam', name: 'Integrated Webcam' },
    ]);
    expect((await listCaptureDevices('ffmpeg', 'darwin', run))[0]).toEqual({
      source: 'avfoundation:FaceTime HD Camera',
      name: 'FaceTime HD Camera',
    });
    expect(await listCaptureDevices('ffmpeg', 'linux', run)).toHaveLength(2);
    expect(asked).toEqual([listArgs('dshow'), listArgs('avfoundation'), listArgs('v4l2')]);
    expect(listArgs('avfoundation')).toEqual([
      '-hide_banner',
      '-list_devices',
      'true',
      '-f',
      'avfoundation',
      '-i',
      '',
    ]);
  });

  it('parses source strings', () => {
    expect(parseSource('test-pattern')).toEqual({ kind: 'test-pattern' });
    expect(parseSource('dshow:Cam: Link')).toEqual({ kind: 'dshow', device: 'Cam: Link' });
    expect(parseSource('v4l2:/dev/video0')).toEqual({ kind: 'v4l2', device: '/dev/video0' });
    expect(parseSource('ndi:Studio')).toEqual({ kind: 'unknown', text: 'ndi:Studio' });
  });
});

describe('inputArgs', () => {
  const box = { width: 640, height: 360, fps: 15 };

  it('draws the test pattern at the output size, in real time', () => {
    expect(inputArgs('test-pattern', box)).toEqual([
      '-re',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=640x360:rate=15',
    ]);
  });

  it('opens a DirectShow device by name with a large real-time buffer', () => {
    expect(inputArgs('dshow:Cam Link 4K', box)).toEqual([
      '-f',
      'dshow',
      '-rtbufsize',
      '64M',
      '-i',
      'video=Cam Link 4K',
    ]);
    expect(
      inputArgs('dshow:USB Capture HDMI', { ...box, captureSize: '1920x1080', captureFps: 30 }),
    ).toEqual([
      '-f',
      'dshow',
      '-rtbufsize',
      '64M',
      '-video_size',
      '1920x1080',
      '-framerate',
      '30',
      '-i',
      'video=USB Capture HDMI',
    ]);
  });

  it('opens an AVFoundation device by name, video only, at 30 fps unless told', () => {
    expect(inputArgs('avfoundation:FaceTime HD Camera', box)).toEqual([
      '-f',
      'avfoundation',
      '-framerate',
      '30',
      '-i',
      'FaceTime HD Camera:none',
    ]);
    expect(inputArgs('avfoundation:Cam', { ...box, captureFps: 25 })).toContain('25');
  });

  it('opens a Video4Linux2 node', () => {
    expect(inputArgs('v4l2:/dev/video0', { ...box, captureSize: '1280x720' })).toEqual([
      '-f',
      'v4l2',
      '-video_size',
      '1280x720',
      '-i',
      '/dev/video0',
    ]);
  });

  it('refuses a source it does not know', () => {
    expect(() => inputArgs('ndi:Studio', box)).toThrow(/Unknown source/);
  });
});
