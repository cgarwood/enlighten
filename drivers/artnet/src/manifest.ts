import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'generic-artnet',
  name: 'Art-Net',
  version: '0.1.0',
  categories: ['lighting', 'protocols'],
  keywords: ['dmx', 'lights', 'dimmer', 'fixture'],
  description:
    'Sends DMX over Art-Net (dmx.set, dmx.blackout) and lets automations react to DMX from a lighting console (trigger: dmx).',
  configFields: [
    {
      type: 'static-text',
      id: 'info',
      label: 'How it works',
      value:
        'Automations and dashboard buttons send DMX with dmx.set. Automations with "trigger: dmx" watch channels received from a console; only watched channels are looked at.',
    },
    {
      type: 'textinput',
      id: 'target',
      label: 'Send to',
      description:
        'The IP address of the Art-Net node, or a broadcast address such as 2.255.255.255. Leave empty to only receive.',
      default: '',
      regex: '/^[0-9.]*$/',
      width: 8,
    },
    {
      type: 'number',
      id: 'universe',
      label: 'Universe',
      description:
        'The 15-bit port address used when an action gives none: net × 256 + subnet × 16 + universe (net 0, subnet 0, universe 1 is 1).',
      default: 0,
      min: 0,
      max: 32767,
      width: 4,
    },
    {
      type: 'checkbox',
      id: 'listen',
      label: 'Receive Art-Net',
      description: 'Listen on UDP port 6454 so automations can react to DMX.',
      default: true,
      width: 4,
    },
    {
      type: 'textinput',
      id: 'bind',
      label: 'Local address',
      description:
        'The IPv4 address of this server to listen on and announce. Leave empty for all interfaces.',
      default: '',
      regex: '/^[0-9.]*$/',
      width: 4,
    },
    {
      type: 'number',
      id: 'refresh',
      label: 'Resend every (s)',
      description:
        'Art-Net nodes expect data at least every few seconds, even when nothing changes.',
      default: 1,
      min: 0.2,
      max: 4,
      step: 0.1,
      width: 4,
    },
    {
      type: 'textinput',
      id: 'name',
      label: 'Node name',
      description: 'The name consoles show when they discover this server.',
      default: 'Enlighten',
      width: 6,
    },
  ],
};
