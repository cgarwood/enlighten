import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'allenheath-dlive',
  name: 'Allen & Heath dLive',
  version: '0.1.0',
  manufacturer: 'Allen & Heath',
  categories: ['audio'],
  keywords: ['mixer', 'sound desk', 'console', 'mixrack', 'digital mixer'],
  description:
    'Faders, mutes and scene recall on a dLive MixRack over MIDI over TCP. Works with the Surface switched off.',
  configFields: [
    {
      type: 'textinput',
      id: 'host',
      label: 'MixRack IP address',
      minLength: 1,
      regex: '/^[A-Za-z0-9.:-]+$/',
      width: 8,
    },
    { type: 'number', id: 'port', label: 'TCP port', default: 51325, min: 1, max: 65535, width: 4 },
    {
      type: 'number',
      id: 'midiChannel',
      label: 'Base MIDI channel',
      tooltip:
        'As set on the desk in Utility / Control / MIDI. dLive uses this channel and the four above it.',
      default: 12,
      min: 1,
      max: 12,
      width: 4,
    },
    {
      type: 'number',
      id: 'pollSeconds',
      label: 'Re-read every (seconds)',
      tooltip: 'How often to re-read faders and mutes, in case the desk does not report changes.',
      default: 5,
      min: 1,
      max: 60,
      width: 4,
    },
    {
      type: 'static-text',
      id: 'channelsHelp',
      label: 'Channels',
      value:
        'List the channels to control, by number as on the desk: single numbers and ranges, such as "1-8, 12". Leave a list empty to control none of that kind.',
    },
    { type: 'textinput', id: 'inputs', label: 'Inputs (1-128)', default: '1-8', width: 6 },
    { type: 'textinput', id: 'dcas', label: 'DCAs (1-24)', default: '', width: 6 },
    { type: 'textinput', id: 'mains', label: 'Mains (1-6)', default: '', width: 6 },
    { type: 'textinput', id: 'muteGroups', label: 'Mute groups (1-8)', default: '', width: 6 },
    {
      type: 'textinput',
      id: 'scenes',
      label: 'Scenes',
      tooltip:
        'Scenes Enlighten may recall, with a name for each, separated by semicolons: "1=Service default; 12=Walk-in". The desk does not share scene names.',
      default: '',
    },
  ],
};
