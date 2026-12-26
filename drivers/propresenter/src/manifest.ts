import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'renewedvision-propresenter',
  name: 'ProPresenter',
  version: '0.1.0',
  manufacturer: 'Renewed Vision',
  description:
    'Slides, timers, looks, screens, media and audio transport, clear layers and macros, over ' +
    "ProPresenter 7's network API.",
  // Not seen announced yet: both names are in ProPresenter 22 for Windows, for its Remote and Stage
  // apps. What is announced with them, and whether the port is the API's, is to be confirmed.
  discovery: ['pro7proremote', 'pro7stagedsply'].map((type) => ({
    mdns: { type },
    config: { host: '{address}', port: '{port}' },
  })),
  configFields: [
    {
      type: 'static-text',
      id: 'help',
      label: '',
      value:
        'In ProPresenter, open Settings > Network, turn on Enable Network and note the port. ' +
        'The API has no password: anyone who can reach that port can control ProPresenter.',
    },
    {
      type: 'textinput',
      id: 'host',
      label: 'IP address or host name',
      minLength: 1,
      regex: '/^[A-Za-z0-9.:-]+$/',
      width: 8,
    },
    { type: 'number', id: 'port', label: 'Port', default: 50001, min: 1, max: 65535, width: 4 },
  ],
};
