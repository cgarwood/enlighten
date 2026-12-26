import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'home-assistant',
  name: 'Home Assistant',
  version: '0.1.0',
  manufacturer: 'Home Assistant',
  categories: ['control-systems'],
  keywords: ['hass', 'smart home', 'lights', 'thermostat', 'hvac', 'switch', 'sensor'],
  description:
    'Lights, switches, fans, thermostats, media players, sensors and helpers from a Home ' +
    'Assistant server, over its WebSocket API.',
  discovery: [
    {
      mdns: { type: 'home-assistant' },
      id: '{txt.uuid}',
      name: ['{txt.location_name}', '{name}'],
      config: { url: ['{txt.internal_url}', 'http://{address}:{port}'] },
    },
  ],
  configFields: [
    {
      type: 'static-text',
      id: 'help',
      label: '',
      value:
        'In Home Assistant, open your profile, then Security, and create a long-lived access ' +
        'token. Enlighten can do anything that user can, so consider a dedicated user.',
    },
    {
      type: 'textinput',
      id: 'url',
      label: 'Home Assistant URL',
      default: 'http://homeassistant.local:8123',
      minLength: 1,
      regex: '/^(https?|wss?):\\/\\/[^\\s]+$/i',
      width: 8,
    },
    {
      type: 'checkbox',
      id: 'allowSelfSigned',
      label: 'Accept a self-signed certificate',
      default: false,
      width: 4,
    },
    { type: 'secret-text', id: 'token', label: 'Long-lived access token', minLength: 1 },
    {
      type: 'textinput',
      id: 'include',
      label: 'Entities to include',
      tooltip:
        'Entity ids separated by commas or spaces; * matches anything, e.g. light.*, ' +
        'switch.nx_wing, sensor.auditorium_*. Leave this and the label empty to include every ' +
        'supported entity.',
      default: '',
      width: 8,
    },
    {
      type: 'textinput',
      id: 'label',
      label: 'Or with this label',
      tooltip:
        'Also include entities that carry this Home Assistant label (its name or id). Needs ' +
        'an administrator token.',
      default: '',
      width: 4,
    },
    {
      type: 'textinput',
      id: 'exclude',
      label: 'Entities to exclude',
      tooltip: 'Same format as the include list; wins over it.',
      default: '',
    },
  ],
};
