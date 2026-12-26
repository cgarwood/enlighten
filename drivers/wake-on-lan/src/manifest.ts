import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'wake-on-lan',
  name: 'Wake-on-LAN computer',
  version: '0.1.0',
  categories: ['power'],
  keywords: ['wol', 'pc', 'mac', 'boot', 'turn on'],
  description:
    'Wakes a computer with a magic packet, and shows whether it is on by checking that it answers on the network.',
  configFields: [
    {
      type: 'textinput',
      id: 'mac',
      label: 'MAC address',
      description: 'The network card that wakes the computer, e.g. 3C:7C:3F:12:34:56.',
      minLength: 1,
      regex: '/^([0-9A-Fa-f]{2}[:-]?){5}[0-9A-Fa-f]{2}$/',
      width: 6,
    },
    {
      type: 'textinput',
      id: 'broadcast',
      label: 'Send to (broadcast address)',
      description:
        '255.255.255.255 reaches the server’s own network. For another subnet, use its broadcast address, e.g. 10.0.20.255 (the router must forward it).',
      default: '255.255.255.255',
      minLength: 1,
      regex: '/^[0-9.]+$/',
      width: 4,
    },
    { type: 'number', id: 'port', label: 'Port', default: 9, min: 1, max: 65535, width: 2 },
    {
      type: 'textinput',
      id: 'host',
      label: 'Computer’s IP address or host name',
      description:
        'Used to tell whether the computer is on. Leave empty and its power shows as unknown.',
      regex: '/^[A-Za-z0-9.:-]*$/',
      width: 6,
    },
    {
      type: 'textinput',
      id: 'checkPorts',
      label: 'Ports to check',
      description:
        'The computer is on when any of these accepts or refuses a connection. 445 and 3389 answer on most Windows PCs, 22 and 5900 on Macs; add the port of a program it runs, such as ProPresenter’s.',
      default: '445, 3389, 22, 5900, 80',
      regex: '/^[0-9,\\s]*$/',
      width: 6,
    },
    {
      type: 'number',
      id: 'pollInterval',
      label: 'Check every (seconds)',
      default: 10,
      min: 2,
      max: 300,
      width: 6,
    },
    {
      type: 'number',
      id: 'bootTimeout',
      label: 'Give up waiting for it to start after (seconds)',
      default: 180,
      min: 10,
      max: 1800,
      width: 6,
    },
  ],
};
