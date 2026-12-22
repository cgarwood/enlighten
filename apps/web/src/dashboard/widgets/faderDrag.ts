/**
 * How a finger moves a fader. Everything is in fader positions, 0–1; `at` is where the finger
 * is along the track, and may lie beyond its ends.
 */

export interface FaderDrag {
  /** The position to set now that the finger is at `at`; undefined while it hasn't moved. */
  move(at: number): number | undefined;
}

export interface FaderDragOptions {
  /** Where the finger went down. */
  at: number;
  /** The fader's position at that moment. */
  value: number;
  /** The admin's floor and ceiling. */
  min: number;
  max: number;
  /** How far the finger must move before the fader does, so a tap changes nothing. */
  threshold: number;
  /** Go straight to the finger instead, also on a tap. */
  jump?: boolean;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const round = (value: number) => Math.round(value * 1000) / 1000;

export function startDrag({ at, value, min, max, threshold, jump }: FaderDragOptions): FaderDrag {
  if (jump) return { move: (now) => round(clamp(now, min, max)) };
  let origin: number | undefined;
  // The desk can put a fader outside the limits. Then it may only come back towards them:
  // forcing it inside on the first touch would be a jump.
  let low = Math.min(min, value);
  let high = Math.max(max, value);
  return {
    move(now) {
      if (origin === undefined) {
        if (Math.abs(now - at) < threshold) return undefined;
        // Count from here, or the fader would skip the threshold.
        origin = now > at ? at + threshold : at - threshold;
      }
      const next = clamp(value + now - origin, low, high);
      low = Math.min(min, next);
      high = Math.max(max, next);
      return round(next);
    },
  };
}
