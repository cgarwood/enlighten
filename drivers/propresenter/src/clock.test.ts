import { describe, expect, it } from 'vitest';
import type { ClockState } from '@enlighten/core';
import { shouldResendClock } from './clock.ts';

const running: ClockState = { kind: 'countdown', ms: 300_000, at: 1_000_000, rate: -1 };

describe('shouldResendClock', () => {
  it('sends the first reading', () => {
    expect(shouldResendClock(undefined, running, 1_000)).toBe(true);
  });

  it('stays quiet while the clock runs as predicted', () => {
    // ProPresenter reports each second; the prediction matches within the tolerance.
    for (let s = 1; s <= 120; s++) {
      const next = { ...running, ms: 300_000 - s * 1_000, at: running.at + s * 1_000 + 40 };
      expect(shouldResendClock(running, next, 1_000)).toBe(false);
    }
  });

  it('resends on a jump beyond the tolerance', () => {
    const jumped = { ...running, ms: 330_000, at: running.at + 1_000 }; // +30 s added
    expect(shouldResendClock(running, jumped, 1_000)).toBe(true);
  });

  it('resends when the clock starts, stops, overruns or changes duration', () => {
    const later = running.at + 5_000;
    const ms = 295_000;
    expect(shouldResendClock(running, { ...running, ms, at: later, rate: 0 }, 1_000)).toBe(true);
    expect(shouldResendClock(running, { ...running, ms, at: later, overrun: true }, 1_000)).toBe(
      true,
    );
    expect(
      shouldResendClock(running, { ...running, ms, at: later, durationMs: 600_000 }, 1_000),
    ).toBe(true);
    expect(shouldResendClock(running, { ...running, ms, at: later, kind: 'countup' }, 1_000)).toBe(
      true,
    );
  });
});
