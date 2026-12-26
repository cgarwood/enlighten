import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'blackmagic-atem',
  name: 'Blackmagic ATEM',
  version: '0.2.0',
  manufacturer: 'Blackmagic Design',
  categories: ['video'],
  keywords: ['switcher', 'vision mixer', 'constellation', 'television studio'],
  description:
    'Program and preview source, cut and auto, keyers, macros and the audio mixer of an ATEM switcher.',
  discovery: [
    {
      // As Companion's ATEM module has it. `unique id` hasn't been seen on a real one yet.
      mdns: { type: 'blackmagic', txt: { class: 'AtemSwitcher' } },
      id: '{txt.unique id}',
      config: { host: '{address}' },
    },
  ],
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
