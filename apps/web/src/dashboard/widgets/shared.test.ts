import { formatDb } from '@enlighten/core/dashboard';
import { describe, expect, it } from 'vitest';
import { clockSpan, levelDb } from './shared.ts';

describe('levelDb', () => {
  it('reads a fader that is fully down as −∞, not 0 dB', () => {
    // What the dLive driver sends at the bottom: no db, as −∞ has no JSON form.
    expect(formatDb(levelDb({ value: 0 }, true))).toBe('−∞');
  });

  it('uses the dB the device reports', () => {
    expect(levelDb({ value: 0.8110236220472441, db: -2 }, true)).toBe(-2);
  });

  it('has no dB for a plain level or an unknown one', () => {
    expect(levelDb({ value: 0.5 }, false)).toBeUndefined();
    expect(levelDb(undefined, true)).toBeUndefined();
  });
});

describe('clockSpan', () => {
  it('fills as a countdown runs down, and stays full past zero', () => {
    const state = { kind: 'countdown', durationMs: 60_000 } as const;
    expect(clockSpan(state, 45_000)).toEqual({ leftMs: 45_000, progress: 0.25 });
    expect(clockSpan(state, -5_000)).toEqual({ leftMs: -5_000, progress: 1 });
  });

  it('counts a playhead against its length', () => {
    expect(clockSpan({ kind: 'playhead', durationMs: 200_000 }, 150_000)).toEqual({
      leftMs: 50_000,
      progress: 0.75,
    });
  });

  it('knows the time left of a countdown without a length, but not its progress', () => {
    expect(clockSpan({ kind: 'countdown' }, 9_000)).toEqual({ leftMs: 9_000 });
  });

  it('knows neither without an end', () => {
    expect(clockSpan({ kind: 'countup' }, 9_000)).toEqual({});
    expect(clockSpan({ kind: 'time-of-day', durationMs: 1 }, 9_000)).toEqual({});
  });
});
