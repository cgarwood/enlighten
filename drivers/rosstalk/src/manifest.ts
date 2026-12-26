import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'generic-rosstalk',
  name: 'RossTalk',
  version: '0.1.0',
  manufacturer: 'Ross Video (protocol)',
  categories: ['protocols'],
  keywords: ['carbonite', 'xpression', 'gpi', 'switcher'],
  description:
    'Sends RossTalk commands (GPI, CC, MEM, …) to a Ross device, and receives RossTalk commands so automations can react to them.',
  configFields: [
    {
      type: 'static-text',
      id: 'help',
      label: 'How it works',
      value:
        'Automations and buttons send commands with rosstalk.send (e.g. "GPI 5"). Enlighten also listens for RossTalk itself, so a Carbonite, DashBoard panel or Companion can send it commands; an automation with "trigger: rosstalk" reacts to them.',
    },
    {
      type: 'textinput',
      id: 'host',
      label: 'Send to: IP address or host name',
      description: 'The device to send commands to. Leave empty to only receive.',
      regex: '/^[A-Za-z0-9.:-]*$/',
      width: 8,
    },
    {
      type: 'number',
      id: 'port',
      label: 'Send to: port',
      default: 7788,
      min: 1,
      max: 65535,
      width: 4,
    },
    {
      type: 'checkbox',
      id: 'listen',
      label: 'Receive RossTalk commands',
      default: true,
      width: 8,
    },
    {
      type: 'number',
      id: 'listenPort',
      label: 'Receive on port',
      default: 7788,
      min: 1,
      max: 65535,
      width: 4,
    },
    {
      type: 'textinput',
      id: 'allowFrom',
      label: 'Accept commands only from',
      description:
        'IP addresses, separated by commas. Leave empty to accept commands from any address.',
      regex: '/^[0-9A-Fa-f.:,\\s]*$/',
    },
  ],
};
