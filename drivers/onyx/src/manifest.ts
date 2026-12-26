import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'obsidian-onyx',
  name: 'Obsidian ONYX',
  version: '0.1.0',
  manufacturer: 'Obsidian Control Systems',
  categories: ['lighting'],
  keywords: ['lights', 'console', 'dmx', 'cuelist', 'martin', 'm-series', 'nx'],
  description:
    'Go, release, pause/back and level of ONYX cuelists over telnet. Connect to ONYX Manager to see which cuelists are active.',
  configFields: [
    {
      type: 'static-text',
      id: 'serverHelp',
      label: 'Which telnet server',
      value:
        'ONYX Manager (Setup / Net Remote, usually port 2323) reports which cuelists are active and lists their names. ONYX itself (Menu / Network-Remote / Telnet, ONYX 4.10 or later) only takes commands, so Enlighten can show only what it last asked for. Enlighten works out which one it reached.',
    },
    {
      type: 'textinput',
      id: 'host',
      label: 'ONYX PC IP address',
      minLength: 1,
      regex: '/^[A-Za-z0-9.:-]+$/',
      width: 8,
    },
    {
      type: 'number',
      id: 'port',
      label: 'Telnet port',
      default: 2323,
      min: 1,
      max: 65535,
      width: 4,
    },
    {
      type: 'textinput',
      id: 'cuelists',
      label: 'Cuelists',
      tooltip:
        'Which cuelists to control, by number: "1-20, 101". Name one with "=": "5=Walk-in; 12=Sermon". Empty means every cuelist ONYX Manager lists. Needed when connecting to ONYX itself, which cannot list them.',
      default: '',
    },
    {
      type: 'number',
      id: 'fadeSeconds',
      label: 'Fade allowance (seconds)',
      tooltip:
        'ONYX Manager reports a cuelist as active only once its fade has finished. For this long after a go or release, Enlighten shows what was asked for rather than what Manager reports. Set it longer than your longest fade.',
      default: 10,
      min: 1,
      max: 120,
      width: 6,
    },
    {
      type: 'number',
      id: 'pollMs',
      label: 'Check active cuelists every (ms)',
      tooltip: 'ONYX Manager only. Faster while a fade allowance is running.',
      default: 1000,
      min: 250,
      max: 10000,
      width: 6,
    },
  ],
};
