/** How a device's health and locked panels are shown on the overviews. */
import type { Health } from './summary.ts';

export const HEALTH: Record<Health, { label: string; dot: string }> = {
  online: { label: 'Online', dot: 'bg-cue' },
  warning: { label: 'Warning', dot: 'bg-pending' },
  starting: { label: 'Starting up', dot: 'bg-pending' },
  offline: { label: 'Offline', dot: 'bg-live' },
  off: { label: 'Off', dot: 'bg-ink-600' },
  disabled: { label: 'Disabled', dot: 'bg-ink-600' },
};

/** "Panels locked", or how many when it isn't all of them. */
export function lockedText(locked: number, panels: number): string {
  if (locked === panels) return panels === 1 ? 'Panel locked' : 'Panels locked';
  return `${locked} of ${panels} panels locked`;
}
