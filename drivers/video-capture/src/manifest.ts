import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'video-capture',
  name: 'Video capture',
  version: '0.1.0',
  categories: ['video'],
  keywords: ['camera', 'webcam', 'usb', 'hdmi', 'preview'],
  description:
    'A webcam or USB capture card on the server, streamed to panels as a delayed, low-bitrate picture. Needs ffmpeg on the server.',
  // The source list is the devices plugged in now, so the driver makes the form.
  configFields: [],
  dynamicConfig: true,
};
