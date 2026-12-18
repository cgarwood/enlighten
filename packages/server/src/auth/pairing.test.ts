import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore } from '../db/config-store.ts';
import { AuthStore } from './auth-store.ts';
import { PAIRING_TTL_MS, PairingManager } from './pairing.ts';
import { RateLimiter } from './rate-limit.ts';

describe('PairingManager', () => {
  let config: ConfigStore;
  let auth: AuthStore;
  let pairing: PairingManager;
  let now: number;
  const tablet = { ip: '10.0.0.20', userAgent: 'iPad' };

  beforeEach(() => {
    now = 1_800_000_000_000;
    config = new ConfigStore({
      path: ':memory:',
      defaultSettings: { siteName: 'Site', roomName: 'Room' },
    });
    auth = new AuthStore({ db: config.db, now: () => now });
    pairing = new PairingManager({ auth, now: () => now });
  });
  afterEach(() => config.close());

  it('hands the panel token to the tablet once, after an admin enters its code', () => {
    const { secret, code } = pairing.start(tablet);
    expect(pairing.poll(secret)).toMatchObject({ status: 'pending', code });
    expect(pairing.pending()).toEqual([
      { ip: tablet.ip, userAgent: 'iPad', createdAt: now, expiresAt: now + PAIRING_TTL_MS },
    ]);

    const panel = pairing.adopt(code.toLowerCase().replace('-', ' '), 'Booth left', 'admin-id');
    expect(panel.name).toBe('Booth left');
    expect(pairing.pending()).toEqual([]);

    const result = pairing.poll(secret);
    expect(result).toMatchObject({ status: 'adopted', panel: { id: panel.id } });
    if (result.status !== 'adopted') throw new Error('not adopted');
    expect(auth.resolvePanel(result.token)?.id).toBe(panel.id);

    expect(pairing.poll(secret)).toEqual({ status: 'expired' }); // token only handed out once
  });

  it('rejects unknown codes and codes already used', () => {
    const { code } = pairing.start(tablet);
    expect(() => pairing.adopt('AAAA-AAAA', 'X', 'a')).toThrow(/No tablet/);
    pairing.adopt(code, 'X', 'a');
    expect(() => pairing.adopt(code, 'Y', 'a')).toThrow(/No tablet/);
    expect(auth.listPanels()).toHaveLength(1);
  });

  it('expires requests after ten minutes', () => {
    const { secret, code } = pairing.start(tablet);
    now += PAIRING_TTL_MS;
    expect(pairing.poll(secret)).toEqual({ status: 'expired' });
    expect(() => pairing.adopt(code, 'X', 'a')).toThrow(/No tablet/);
  });

  it('limits waiting requests per address', () => {
    for (let i = 0; i < 3; i++) pairing.start(tablet);
    expect(() => pairing.start(tablet)).toThrow(/already has pairing requests/);
    expect(() => pairing.start({ ...tablet, ip: '10.0.0.21' })).not.toThrow();
  });
});

describe('RateLimiter', () => {
  it('blocks a key after the limit until the window passes', () => {
    let now = 0;
    const limiter = new RateLimiter({ limit: 2, windowMs: 60_000, now: () => now });
    limiter.hit('a');
    expect(limiter.blocked('a')).toBeUndefined();
    limiter.hit('a');
    expect(limiter.blocked('a')).toBe(60);
    expect(limiter.blocked('b')).toBeUndefined();
    now = 60_000;
    expect(limiter.blocked('a')).toBeUndefined();
    limiter.hit('a');
    limiter.reset('a');
    expect(limiter.blocked('a')).toBeUndefined();
  });
});
