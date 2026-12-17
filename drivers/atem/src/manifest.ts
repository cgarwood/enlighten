import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'blackmagic-atem',
  name: 'Blackmagic ATEM',
  version: '0.1.0',
  manufacturer: 'Blackmagic Design',
  description: 'Program and preview source, cut and auto transition on an ATEM switcher.',
  configFields: [
    {
      type: 'textinput',
      id: 'host',
      label: 'IP address',
      minLength: 1,
      regex: '/^[A-Za-z0-9.:-]+$/',
      width: 8,
    },
    {
      type: 'number',
      id: 'mixEffects',
      label: 'M/E buses to show',
      tooltip: 'Only M/E buses the switcher actually has are shown.',
      default: 1,
      min: 1,
      max: 4,
      width: 4,
    },
  ],
};
