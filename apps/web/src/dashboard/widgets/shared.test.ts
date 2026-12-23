import { formatDb } from '@enlighten/core/dashboard';
import { describe, expect, it } from 'vitest';
import { levelDb } from './shared.ts';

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
