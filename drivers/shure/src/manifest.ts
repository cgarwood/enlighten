import type { DriverManifest } from '@enlighten/core';

export const DEFAULT_PORT = 2202;

export const manifest: DriverManifest = {
  id: 'shure-wireless',
  name: 'Shure wireless receiver',
  version: '0.1.0',
  manufacturer: 'Shure',
  categories: ['audio'],
  keywords: ['microphone', 'mic', 'wireless', 'rf', 'ulxd', 'qlxd', 'slxd', 'axient'],
  description:
    'Battery, transmitter status, frequency, RF and audio levels of ULX-D, QLX-D, SLX-D and Axient Digital receivers, and channel mute where the receiver has one.',
  configFields: [
    {
      type: 'static-text',
      id: 'info',
      label: 'About',
      value:
        'Add one device per receiver. The model and its channels are recognised by themselves. Enlighten turns on the receiver’s metering, which is off by default, and changes nothing else unless asked to mute.',
    },
    {
      type: 'textinput',
      id: 'host',
      label: 'IP address',
      tooltip: 'The receiver’s Shure Control address, not its Dante address.',
      minLength: 1,
      regex: '/^[A-Za-z0-9.:-]+$/',
      width: 8,
    },
    {
      type: 'number',
      id: 'port',
      label: 'Port',
      default: DEFAULT_PORT,
      min: 1,
      max: 65535,
      width: 4,
    },
    {
      type: 'number',
      id: 'meterMs',
      label: 'Meter interval (ms)',
      tooltip: 'How often the receiver sends audio and RF levels.',
      default: 200,
      min: 100,
      max: 5000,
      width: 4,
    },
  ],
};
