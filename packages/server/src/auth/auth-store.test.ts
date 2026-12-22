import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore } from '../db/config-store.ts';
import { AuthError, AuthStore, SESSION_TTL_MS } from './auth-store.ts';
import {
  codesMatch,
  hashPassword,
  hashToken,
  newCode,
  normalizeCode,
  verifyPassword,
} from './secrets.ts';

const FAST = { N: 2 ** 10, r: 8, p: 1 };

describe('secrets', () => {
  it('verifies a password against its hash and rejects others', async () => {
    const hash = await hashPassword('correct horse', FAST);
    expect(hash).toMatch(/^scrypt\$1024\$8\$1\$/);
    expect(await verifyPassword('correct horse', hash)).toBe(true);
    expect(await verifyPassword('correct hors', hash)).toBe(false);
    expect(await verifyPassword('correct horse', 'garbage')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$3$8$1$AAAA$AAAA')).toBe(false);
  });

  it('salts each hash', async () => {
    expect(await hashPassword('same', FAST)).not.toBe(await hashPassword('same', FAST));
  });

  it('makes readable codes that match loosely', () => {
    const code = newCode(2);
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(normalizeCode(' k7pq-4xmn ')).toBe('K7PQ4XMN');
    expect(codesMatch('k7pq 4xmn', 'K7PQ-4XMN')).toBe(true);
    expect(codesMatch('K7PQ-4XMM', 'K7PQ-4XMN')).toBe(false);
    expect(codesMatch('K7PQ', 'K7PQ-4XMN')).toBe(false);
  });
});

describe('AuthStore', () => {
  let config: ConfigStore;
  let auth: AuthStore;
  let now: number;

  beforeEach(() => {
    now = 1_800_000_000_000;
    config = new ConfigStore({
      path: ':memory:',
      defaultSettings: { siteName: 'Site', roomName: 'Room' },
    });
    auth = new AuthStore({ db: config.db, scryptCost: FAST, now: () => now });
  });
  afterEach(() => config.close());

  const admin = () => auth.createUser({ username: 'admin', role: 'admin', password: 'password1' });

  it('creates users and signs them in, case-insensitively by username', async () => {
    const user = await admin();
    expect(user).toMatchObject({ username: 'admin', displayName: 'admin', role: 'admin' });
    expect(await auth.verifyLogin('ADMIN', 'password1')).toMatchObject({ id: user.id });
    expect(await auth.verifyLogin('admin', 'wrong-password')).toBeUndefined();
    expect(await auth.verifyLogin('nobody', 'password1')).toBeUndefined();
  });

  it('rejects bad usernames, short passwords and duplicate usernames', async () => {
    await admin();
    await expect(
      auth.createUser({ username: 'has space', role: 'technician', password: 'password1' }),
    ).rejects.toMatchObject({ statusCode: 400, fields: { username: expect.any(String) } });
    await expect(
      auth.createUser({ username: 'tech', role: 'technician', password: 'short' }),
    ).rejects.toMatchObject({ statusCode: 400, fields: { password: expect.any(String) } });
    await expect(
      auth.createUser({ username: 'Admin', role: 'technician', password: 'password1' }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('creates the first user only once when asked to', async () => {
    await auth.createUser(
      { username: 'first', role: 'admin', password: 'password1' },
      { onlyIfNoUsers: true },
    );
    await expect(
      auth.createUser(
        { username: 'second', role: 'admin', password: 'password1' },
        { onlyIfNoUsers: true },
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('keeps at least one active admin', async () => {
    const first = await admin();
    await expect(auth.updateUser(first.id, { role: 'technician' })).rejects.toBeInstanceOf(
      AuthError,
    );
    await expect(auth.updateUser(first.id, { disabled: true })).rejects.toBeInstanceOf(AuthError);
    expect(() => auth.deleteUser(first.id)).toThrow(AuthError);

    const second = await auth.createUser({ username: 'b', role: 'admin', password: 'password1' });
    await auth.updateUser(first.id, { role: 'technician' });
    expect(() => auth.deleteUser(second.id)).toThrow(AuthError);
  });

  it('resolves sessions until they expire, extending them with use', async () => {
    const user = await admin();
    const token = auth.createSession(user.id, 'test');
    expect(auth.resolveSession(token)?.user.id).toBe(user.id);
    expect(auth.resolveSession('not-a-token')).toBeUndefined();

    now += SESSION_TTL_MS - 1000;
    expect(auth.resolveSession(token)).toBeDefined(); // used: extended for another TTL
    now += SESSION_TTL_MS - 1000;
    expect(auth.resolveSession(token)).toBeDefined();
    now += SESSION_TTL_MS + 1;
    expect(auth.resolveSession(token)).toBeUndefined();
    expect(auth.pruneExpiredSessions()).toBe(1);
  });

  it('ends sessions on sign-out, password change, role change, disable and delete', async () => {
    const user = await admin();
    const tech = await auth.createUser({
      username: 't',
      role: 'technician',
      password: 'password1',
    });

    const a = auth.createSession(user.id);
    auth.endSession(hashToken(a));
    expect(auth.resolveSession(a)).toBeUndefined();

    const keep = auth.createSession(user.id);
    const other = auth.createSession(user.id);
    await auth.updateUser(user.id, { password: 'password2' }, { keepSession: hashToken(keep) });
    expect(auth.resolveSession(keep)).toBeDefined();
    expect(auth.resolveSession(other)).toBeUndefined();
    expect(await auth.verifyLogin('admin', 'password2')).toBeDefined();

    const t1 = auth.createSession(tech.id);
    await auth.updateUser(tech.id, { displayName: 'Tech' });
    expect(auth.resolveSession(t1)).toBeDefined(); // a name change keeps sessions
    await auth.updateUser(tech.id, { role: 'admin' });
    expect(auth.resolveSession(t1)).toBeUndefined();

    const t2 = auth.createSession(tech.id);
    await auth.updateUser(tech.id, { disabled: true });
    expect(auth.resolveSession(t2)).toBeUndefined();
    expect(await auth.verifyLogin('t', 'password1')).toBeUndefined();

    const t3 = auth.createSession(user.id);
    await auth.updateUser(tech.id, { disabled: false });
    auth.deleteUser(tech.id);
    expect(auth.resolveSession(t3)).toBeDefined(); // other users unaffected
  });

  it('adopts, renames and removes panels', async () => {
    const user = await admin();
    const { panel, token } = auth.createPanel('Booth left', user.id);
    expect(panel).toMatchObject({ name: 'Booth left', adoptedBy: user.id });
    expect(auth.resolvePanel(token)).toMatchObject({ id: panel.id, lastSeenAt: now });
    expect(auth.renamePanel(panel.id, 'Booth right').name).toBe('Booth right');
    expect(auth.listPanels()).toHaveLength(1);

    auth.deletePanel(panel.id);
    expect(auth.resolvePanel(token)).toBeUndefined();
    expect(() => auth.deletePanel(panel.id)).toThrow(AuthError);
  });

  it('remembers panels by their former names, until another panel takes them', () => {
    const a = auth.createPanel('Stage left').panel.id;
    auth.renamePanel(a, 'Booth');
    auth.renamePanel(a, 'Booth');
    expect(auth.getPanel(a)).toMatchObject({ name: 'Booth', formerNames: ['Stage left'] });
    auth.renamePanel(a, 'Stage left');
    expect(auth.getPanel(a)?.formerNames).toEqual(['Booth']);

    const b = auth.createPanel('Booth').panel.id;
    expect(auth.getPanel(a)?.formerNames).toBeUndefined();
    expect(() => auth.renamePanel(b, 'stage LEFT')).toThrow('That name is taken');
    expect(() => auth.createPanel('Stage left')).toThrow('That name is taken');
  });
});
