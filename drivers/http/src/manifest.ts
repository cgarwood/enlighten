import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'generic-http',
  name: 'HTTP / REST',
  version: '0.1.0',
  categories: ['protocols'],
  keywords: ['web', 'api', 'webhook', 'url', 'json'],
  description:
    'Sends HTTP requests to a device or service with a web API. What to send is written in automations and on buttons (http.request).',
  configFields: [
    {
      type: 'textinput',
      id: 'baseUrl',
      label: 'Base URL',
      description:
        'e.g. http://10.0.0.20:8080/api. Requests name a path under it, so a panel can only reach what is below it. Put a login in the fields below, not in the URL.',
      minLength: 1,
      regex: '/^https?:\\/\\/[^\\s/?#@]+(\\/[^\\s?#]*)?$/',
    },
    {
      type: 'textinput',
      id: 'username',
      label: 'User name (basic authentication)',
      description: 'Leave empty if the device needs no login.',
      width: 6,
    },
    { type: 'secret-text', id: 'password', label: 'Password', width: 6 },
    {
      type: 'secret-text',
      id: 'token',
      label: 'Bearer token',
      description: 'Sent as "Authorization: Bearer …". Leave empty if not needed.',
    },
    {
      type: 'textinput',
      id: 'apiKeyHeader',
      label: 'API key header',
      description: 'e.g. X-API-Key. Leave empty if not needed.',
      regex: "/^[A-Za-z0-9!#$%&'*+.^_`|~-]*$/",
      width: 6,
    },
    { type: 'secret-text', id: 'apiKey', label: 'API key', width: 6 },
    {
      type: 'number',
      id: 'timeout',
      label: 'Request timeout (seconds)',
      default: 4,
      min: 0.5,
      max: 4.5,
      step: 0.5,
      width: 6,
    },
    {
      type: 'textinput',
      id: 'healthPath',
      label: 'Health check path',
      description:
        'Optional, e.g. /status. Enlighten requests it every 30 seconds and shows the device as disconnected when it fails. Leave empty to treat the device as always connected.',
      regex: '/^(\\/[^\\s]*)?$/',
      width: 6,
    },
  ],
};
