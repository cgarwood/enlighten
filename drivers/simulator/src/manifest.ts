import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'simulator',
  name: 'Simulator',
  version: '0.1.0',
  manufacturer: 'Enlighten',
  description:
    'A fake mixer, video switcher, projector and countdown, for trying Enlighten without hardware.',
  configFields: [
    {
      type: 'static-text',
      id: 'info',
      label: 'About',
      value: 'Simulates devices in memory. Nothing is sent on the network.',
    },
    { type: 'number', id: 'channels', label: 'Mixer channels', default: 6, min: 1, max: 32 },
    { type: 'number', id: 'sources', label: 'Switcher sources', default: 4, min: 2, max: 16 },
    {
      type: 'number',
      id: 'latencyMs',
      label: 'Confirmation delay (ms)',
      tooltip: 'How long the simulated device takes to confirm each change.',
      default: 150,
      min: 0,
      max: 5000,
    },
    { type: 'checkbox', id: 'meters', label: 'Send audio meters', default: true },
    {
      type: 'checkbox',
      id: 'offline',
      label: 'Simulate the device being unreachable',
      default: false,
    },
  ],
};
