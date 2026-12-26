import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'roku',
  name: 'Roku TV',
  version: '0.1.0',
  manufacturer: 'Roku',
  categories: ['displays'],
  keywords: ['television', 'streaming', 'tcl', 'hisense'],
  description:
    'A Roku TV (TCL, Hisense, Sharp, onn. and others) or Roku streaming player over Roku’s External Control Protocol: power, inputs, apps and remote keys.',
  discovery: [
    {
      ssdp: { st: 'roku:ecp' },
      // "uuid:roku:ecp:" and the serial number.
      id: '{usn}',
      config: { host: '{address}', port: '{port}' },
    },
  ],
  configFields: [
    {
      type: 'static-text',
      id: 'help',
      label: 'Before you add it',
      value:
        'On the TV, turn on Settings › System › Power › Fast TV start, or the TV stops answering on the network when it is off and can’t be turned on. Set Settings › System › Advanced system settings › Control by mobile apps › Network access to Default or Permissive. Give the TV a fixed IP address (a DHCP reservation on the router).',
    },
    {
      type: 'textinput',
      id: 'host',
      label: 'IP address or host name',
      minLength: 1,
      regex: '/^[A-Za-z0-9.:-]+$/',
      width: 8,
    },
    { type: 'number', id: 'port', label: 'Port', default: 8060, min: 1, max: 65535, width: 4 },
    {
      type: 'number',
      id: 'pollInterval',
      label: 'Check every (seconds)',
      description:
        'How often to read power and what is on screen. Roku TVs only report when asked.',
      default: 3,
      min: 1,
      max: 60,
      width: 6,
    },
    {
      type: 'checkbox',
      id: 'apps',
      label: 'Show apps',
      description: 'Add an Apps entity that lists the installed apps and launches them.',
      default: true,
      width: 6,
    },
  ],
};
