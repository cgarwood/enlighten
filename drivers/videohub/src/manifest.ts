import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'blackmagic-videohub',
  name: 'Blackmagic Videohub',
  version: '0.1.0',
  manufacturer: 'Blackmagic Design',
  categories: ['video'],
  keywords: ['router', 'matrix', 'sdi', 'routing'],
  description: 'Routes inputs to outputs on a Videohub router over its Ethernet protocol.',
  discovery: [
    {
      // As Companion's Videohub module has it. `unique id` hasn't been seen on a real one yet.
      mdns: { type: 'blackmagic', txt: { class: 'Videohub' } },
      id: '{txt.unique id}',
      config: { host: '{address}' },
    },
  ],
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
