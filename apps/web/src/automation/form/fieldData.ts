/** Fixed choices the forms offer. */
export { EVENT_FILTERS, MidiEventTypes } from '@enlighten/core';

export const WEEKDAYS_SHORT = [
  ['mon', 'Mon'],
  ['tue', 'Tue'],
  ['wed', 'Wed'],
  ['thu', 'Thu'],
  ['fri', 'Fri'],
  ['sat', 'Sat'],
  ['sun', 'Sun'],
] as const;

export const MODES = [
  ['single', 'Single'],
  ['restart', 'Restart'],
  ['queued', 'Queued'],
  ['parallel', 'Parallel'],
] as const;

export const MODE_HINT: Record<string, string> = {
  single: 'Started again while running: the new start is ignored.',
  restart: 'Started again while running: the running one stops and it starts over.',
  queued: 'Started again while running: it runs again afterwards.',
  parallel: 'Started again while running: both run at once.',
};
