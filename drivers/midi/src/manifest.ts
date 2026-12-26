import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'generic-midi',
  name: 'MIDI',
  version: '0.1.0',
  categories: ['protocols'],
  keywords: ['rtp-midi', 'notes', 'control change'],
  description:
    'Sends MIDI from automations and dashboard buttons, and lets automations react to incoming MIDI, over network MIDI (RTP-MIDI) or the computer’s MIDI ports.',
  configFields: [
    {
      type: 'dropdown',
      id: 'mode',
      label: 'Connection',
      choices: [
        { id: 'rtp-listen', label: 'Network MIDI: wait for a session' },
        { id: 'rtp-connect', label: 'Network MIDI: connect to a host' },
        { id: 'port', label: 'MIDI ports on this computer' },
      ],
      default: 'rtp-listen',
      width: 6,
    },
    {
      type: 'textinput',
      id: 'name',
      label: 'Session name',
      default: 'Enlighten',
      tooltip: 'The name other computers see for this network MIDI session.',
      width: 6,
    },
    {
      type: 'static-text',
      id: 'help-network',
      label: 'Network MIDI',
      value:
        'Wait for a session: a Mac (Audio MIDI Setup → Network) or a PC running rtpMIDI connects to this server on the port below. Connect to a host: Enlighten starts the session with the host and port below.',
    },
    {
      type: 'textinput',
      id: 'host',
      label: 'Host (connect mode)',
      regex: '/^[A-Za-z0-9.:-]*$/',
      width: 8,
    },
    {
      type: 'number',
      id: 'port',
      label: 'Port (network modes)',
      tooltip: 'The session’s control port; the data port is the one above it.',
      default: 5004,
      min: 1,
      max: 65534,
      width: 4,
    },
    {
      type: 'static-text',
      id: 'help-ports',
      label: 'MIDI ports',
      value:
        'For USB MIDI interfaces on the computer running Enlighten. Part of the port’s name is enough, e.g. "UM-ONE". Leave one empty to only send or only receive.',
    },
    { type: 'textinput', id: 'inputPort', label: 'Input port (port mode)', width: 6 },
    { type: 'textinput', id: 'outputPort', label: 'Output port (port mode)', width: 6 },
  ],
};
