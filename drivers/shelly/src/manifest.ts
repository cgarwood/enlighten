import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'shelly',
  name: 'Shelly relay or plug',
  version: '0.1.0',
  manufacturer: 'Shelly',
  categories: ['power'],
  keywords: ['outlet', 'switch', 'smart plug', 'energy'],
  description:
    'A Shelly Wi-Fi or Ethernet relay, switch or smart plug, over the local network: relays on and off, power use and wall-switch inputs. Works with Gen1 and with Plus, Pro, Gen3 and Gen4 devices.',
  // The announced name is the device's id ("shellyplus1pm-a8032ab12345"), not the name given to it.
  discovery: [
    // Gen2 and later.
    { mdns: { type: 'shelly' }, id: '{name}', config: { host: '{address}', port: '{port}' } },
    // Gen1, which only announces its web page.
    {
      mdns: { type: 'http', name: 'shelly*' },
      id: '{name}',
      config: { host: '{address}', port: '{port}' },
    },
  ],
  configFields: [
    {
      type: 'static-text',
      id: 'help',
      label: 'Before you add it',
      value:
        'Give the Shelly a fixed IP address (a DHCP reservation on the router). In its own app or web page, name each output and set what it does after a power cut; the names show here. The Shelly cloud isn’t needed.',
    },
    {
      type: 'textinput',
      id: 'host',
      label: 'IP address or host name',
      minLength: 1,
      regex: '/^[A-Za-z0-9.-]+$/',
      width: 8,
    },
    { type: 'number', id: 'port', label: 'Port', default: 80, min: 1, max: 65535, width: 4 },
    {
      type: 'secret-text',
      id: 'password',
      label: 'Password',
      description: 'Only if a login is set on the Shelly.',
      width: 6,
    },
    {
      type: 'textinput',
      id: 'username',
      label: 'User name (Gen1 only)',
      description: 'Newer devices always use “admin”.',
      default: 'admin',
      width: 6,
    },
    {
      type: 'number',
      id: 'pollInterval',
      label: 'Check every (seconds, Gen1 only)',
      description: 'Gen1 devices only report when asked. Newer ones send changes at once.',
      default: 2,
      min: 1,
      max: 60,
      width: 6,
    },
  ],
};
