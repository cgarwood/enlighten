/** How a device's health and the service lock are shown on the overviews. */
import type { Health } from './summary.ts';

export const HEALTH: Record<Health, { label: string; dot: string }> = {
  online: { label: 'Online', dot: 'bg-cue' },
  warning: { label: 'Warning', dot: 'bg-pending' },
  starting: { label: 'Starting up', dot: 'bg-pending' },
  offline: { label: 'Offline', dot: 'bg-live' },
  off: { label: 'Off', dot: 'bg-ink-600' },
  disabled: { label: 'Disabled', dot: 'bg-ink-600' },
};

export const LOCK = {
  off: { text: 'Unlocked', tone: 'bg-ink-700 text-ink-300' },
  held: { text: 'Service lock on', tone: 'bg-live/15 text-live' },
  free: { text: 'Lock on elsewhere', tone: 'bg-pending/15 text-pending' },
} as const;
