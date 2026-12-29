import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'planning-center-services',
  name: 'Planning Center Services',
  version: '0.1.0',
  manufacturer: 'Planning Center',
  categories: ['presentation'],
  keywords: ['pco', 'planning center online', 'services live', 'order of service', 'run sheet'],
  description:
    'The order of service from Planning Center: items, lengths and notes, and where Services Live is. Can also run Services Live, if allowed. Needs the internet.',
  configFields: [
    {
      type: 'static-text',
      id: 'help',
      label: 'Before you add it',
      value:
        'Create a Personal Access Token at api.planningcenteronline.com/oauth/applications and copy its two parts here. Enlighten sees and does what the person who made it can. Add one device for each service type.',
    },
    { type: 'textinput', id: 'applicationId', label: 'Client ID', minLength: 1 },
    { type: 'secret-text', id: 'secret', label: 'Secret', minLength: 1 },
    {
      type: 'textinput',
      id: 'serviceType',
      label: 'Service type',
      description:
        'Its name as Planning Center shows it, e.g. “Sunday Morning”, or its number. May be left empty if there is only one.',
    },
    {
      type: 'checkbox',
      id: 'allowControl',
      label: 'Let panels run Services Live',
      description:
        'Adds taking control, Next and Previous. These change what everyone watching Live sees, and the times Planning Center records. Without it, Enlighten only reads.',
      default: false,
    },
  ],
};
