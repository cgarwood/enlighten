import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'blackmagic-videohub',
  name: 'Blackmagic Videohub',
  version: '0.1.0',
  manufacturer: 'Blackmagic Design',
  description: 'Routes inputs to outputs on a Videohub router over its Ethernet protocol.',
  configFields: [
    {
      type: 'textinput',
      id: 'host',
      label: 'IP address or host name',
      minLength: 1,
      regex: '/^[A-Za-z0-9.:-]+$/',
      width: 8,
    },
    { type: 'number', id: 'port', label: 'TCP port', default: 9990, min: 1, max: 65535, width: 4 },
  ],
};
