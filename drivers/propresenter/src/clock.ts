import { clockValueAt, type ClockState } from '@enlighten/core';

/**
 * Whether a new clock reading needs sending. Panels predict a clock from its last reference
 * point, so a reading is only news when the clock starts, stops, changes shape, or has drifted
 * from that prediction by more than the tolerance (see docs/driver-interface.md, Clocks).
 */
export function shouldResendClock(
  last: ClockState | undefined,
  next: ClockState,
  toleranceMs: number,
): boolean {
  if (!last) return true;
  if (
    last.kind !== next.kind ||
    last.rate !== next.rate ||
    last.durationMs !== next.durationMs ||
    (last.overrun ?? false) !== (next.overrun ?? false)
  ) {
    return true;
  }
  return Math.abs(clockValueAt(last, next.at) - next.ms) > toleranceMs;
}
