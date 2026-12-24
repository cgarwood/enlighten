/** The settings form, which lists the capture devices plugged in now. */
import type { ConfigField } from '@enlighten/core';
import { TEST_PATTERN, type CaptureDevice } from './devices.ts';

export const RESOLUTIONS = ['426x240', '640x360', '854x480', '1280x720', '1920x1080'] as const;

/**
 * The settings form: the devices found now, the test pattern, and how to encode. `problem` is why
 * ffmpeg can't be used, shown at the top; `current` keeps a configured device that is unplugged
 * now selectable.
 */
export function settingsFields(
  devices: CaptureDevice[],
  problem?: string,
  current?: string,
): ConfigField[] {
  const choices = [
    { id: TEST_PATTERN, label: 'Test pattern (no camera needed)' },
    ...devices.map((d) => ({ id: d.source, label: d.name })),
  ];
  if (current && !choices.some((c) => c.id === current)) {
    choices.push({ id: current, label: `${current.replace(/^[a-z0-9]+:/, '')} (not connected)` });
  }
  return [
    ...(problem
      ? [{ type: 'static-text' as const, id: 'ffmpeg', label: 'ffmpeg', value: problem }]
      : []),
    {
      type: 'dropdown',
      id: 'source',
      label: 'Source',
      description:
        devices.length > 0
          ? 'The capture devices this server can see now. Plug a device in and reopen this form to see it.'
          : 'No capture devices found. Plug one in and reopen this form.',
      choices,
      default: devices[0]?.source ?? TEST_PATTERN,
    },
    {
      type: 'dropdown',
      id: 'mode',
      label: 'Delivery',
      description:
        'H.264 plays smoothly with about a second of delay. JPEG sends still pictures, for very low frame rates or old panels.',
      choices: [
        { id: 'h264', label: 'H.264 video' },
        { id: 'jpeg', label: 'JPEG stills' },
      ],
      default: 'h264',
      width: 6,
    },
    {
      type: 'dropdown',
      id: 'resolution',
      label: 'Picture size on panels',
      choices: RESOLUTIONS.map((r) => ({ id: r, label: r.replace('x', ' × ') })),
      default: '640x360',
      width: 6,
    },
    {
      type: 'number',
      id: 'fps',
      label: 'Frames per second',
      description: 'For JPEG stills, 1 or 2 is usual.',
      default: 15,
      min: 0.2,
      max: 30,
      step: 0.1,
      width: 4,
    },
    {
      type: 'number',
      id: 'bitrate',
      label: 'Bitrate (kbit/s)',
      description: 'H.264 only. 400–800 suits 640 × 360.',
      default: 600,
      min: 100,
      max: 8000,
      width: 4,
    },
    {
      type: 'number',
      id: 'maxViewers',
      label: 'Most panels at once',
      description: 'More are told the limit is reached, so video can’t crowd the network.',
      default: 6,
      min: 1,
      max: 50,
      width: 4,
    },
    {
      type: 'dropdown',
      id: 'encoder',
      label: 'Encoder',
      description:
        'A hardware encoder takes the work off the processor where the server has one. If it fails to start, software is used.',
      choices: [
        { id: 'libx264', label: 'Software (libx264)' },
        { id: 'h264_qsv', label: 'Intel Quick Sync' },
        { id: 'h264_nvenc', label: 'NVIDIA NVENC' },
        { id: 'h264_videotoolbox', label: 'Apple VideoToolbox' },
        { id: 'h264_vaapi', label: 'VA-API (Linux)' },
      ],
      default: 'libx264',
      width: 6,
    },
    {
      type: 'textinput',
      id: 'captureSize',
      label: 'Capture size',
      description:
        'Ask the device for this size, e.g. 1920x1080. Leave blank for its default; some capture cards need it.',
      regex: '/^(\\d{2,5}x\\d{2,5})?$/',
      width: 6,
    },
    {
      type: 'number',
      id: 'captureFps',
      label: 'Capture frame rate',
      description: 'Ask the device for this rate, e.g. 30. 0 leaves its default.',
      default: 0,
      min: 0,
      max: 120,
      width: 6,
    },
  ];
}
