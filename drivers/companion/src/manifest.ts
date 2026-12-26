import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'bitfocus-companion',
  name: 'Companion',
  version: '0.1.0',
  manufacturer: 'Bitfocus',
  categories: ['control-systems'],
  keywords: ['stream deck', 'buttons', 'satellite'],
  description:
    'Presses Companion buttons, shows them live on panels, and reads Companion variables and connection health.',
  // Companion 5 announces its satellite port; 5.2 shortened the type and still sends the old one.
  discovery: ['comp-sat-tcp', 'companion-satellite-tcp'].map((type) => ({
    mdns: { type },
    id: '{txt.id}',
    config: { host: '{address}', satellitePort: '{port}' },
  })),
  configFields: [
    {
      type: 'textinput',
      id: 'host',
      label: 'IP address or host name',
      minLength: 1,
      regex: '/^[A-Za-z0-9._-]+$/',
      width: 6,
    },
    {
      type: 'number',
      id: 'port',
      label: 'Companion port',
      description: 'The port of Companion’s own web page.',
      default: 8000,
      min: 1,
      max: 65535,
      width: 3,
    },
    {
      type: 'number',
      id: 'satellitePort',
      label: 'Satellite port',
      description: 'For live buttons.',
      default: 16622,
      min: 1,
      max: 65535,
      width: 3,
    },
    {
      type: 'textinput',
      id: 'variables',
      label: 'Variables',
      description:
        'The Companion variables to read, separated by commas, e.g. atem:pgm1_input, custom:service_name. Custom variables can also be set.',
    },
    {
      type: 'number',
      id: 'pollInterval',
      label: 'Read variables every (seconds)',
      default: 1,
      min: 0.5,
      max: 60,
      step: 0.5,
    },
    {
      type: 'textinput',
      id: 'buttons',
      label: 'Live buttons',
      description:
        'Buttons to show as Companion draws them, separated by commas: a page (1), a button (1/0/2: page/row/column, as Companion shows it) or a block (1/0/0-1/1/3). Needs “Enable Button Subscriptions API” turned on in Companion’s settings, under Satellite. Pressing buttons from automations doesn’t need this.',
    },
    {
      type: 'number',
      id: 'columns',
      label: 'Columns on a page',
      default: 8,
      min: 1,
      max: 32,
      width: 6,
    },
    { type: 'number', id: 'rows', label: 'Rows on a page', default: 4, min: 1, max: 32, width: 6 },
  ],
};
