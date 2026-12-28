/**
 * Accounts, sign-in sessions and adopted panels, kept in the config database.
 *
 * Tokens are never stored, only their hashes (see secrets.ts). Every check that a token is
 * still good goes through `resolveSession` or `resolvePanel`, which the HTTP layer calls on
 * each request and the WebSocket layer calls on connect and periodically after.
 */
import { randomUUID } from 'node:crypto';
import { and, count, eq, gt, lt, ne } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  USERNAME_PATTERN,
  type PanelIdentity,
  type UserInfo,
  type UserRole,
} from '@enlighten/core';
import { panels, sessions, users } from '../db/schema.ts';
import type { PanelLockConfig } from './panel-locks.ts';
import {
  DEFAULT_SCRYPT_COST,
  hashPassword,
  hashToken,
  newToken,
  verifyPassword,
  type ScryptCost,
} from './secrets.ts';

/** How long a sign-in lasts without use. Each use extends it. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Extend a session (one database write) at most this often. */
const SESSION_TOUCH_MS = 60 * 60 * 1000;
/** Record a panel's last-seen time at most this often. */
const PANEL_TOUCH_MS = 60 * 1000;

export class AuthError extends Error {
  readonly statusCode: number;
  readonly fields: Record<string, string> | undefined;

  constructor(statusCode: number, message: string, fields?: Record<string, string>) {
    super(message);
    this.statusCode = statusCode;
    this.fields = fields;
  }
}

export interface NewUser {
  username: string;
  displayName?: string | undefined;
  role: UserRole;
  password: string;
}

export interface UserPatch {
  displayName?: string;
  role?: UserRole;
  disabled?: boolean;
  password?: string;
}

export interface PanelRecord extends PanelIdentity {
  createdAt: number;
  adoptedBy?: string;
  lastSeenAt?: number;
}

export interface ResolvedSession {
  user: UserInfo;
  tokenHash: string;
}

type UserRow = typeof users.$inferSelect;
type PanelRow = typeof panels.$inferSelect;

function toUserInfo(row: UserRow): UserInfo {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    disabled: row.disabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toPanelRecord(row: PanelRow): PanelRecord {
  return {
    id: row.id,
    name: row.name,
    ...(row.formerNames.length > 0 ? { formerNames: row.formerNames } : {}),
    createdAt: row.createdAt,
    ...(row.adoptedBy ? { adoptedBy: row.adoptedBy } : {}),
    ...(row.lastSeenAt ? { lastSeenAt: row.lastSeenAt } : {}),
    ...(row.roomId ? { room: row.roomId } : {}),
  };
}

function checkPassword(password: string): void {
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    throw new AuthError(400, 'Invalid password', {
      password: `Use ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters`,
    });
  }
}

function checkName(field: string, value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 100) {
    throw new AuthError(400, 'Invalid name', { [field]: 'Use 1 to 100 characters' });
  }
  return trimmed;
}

export interface AuthStoreOptions {
  db: BetterSQLite3Database;
  scryptCost?: ScryptCost;
  now?: () => number;
}

export class AuthStore {
  readonly #db: BetterSQLite3Database;
  readonly #cost: ScryptCost;
  readonly #now: () => number;
  /** Compared against when a username doesn't exist, so the reply takes as long either way. */
  #dummyHash: Promise<string> | undefined;

  constructor(options: AuthStoreOptions) {
    this.#db = options.db;
    this.#cost = options.scryptCost ?? DEFAULT_SCRYPT_COST;
    this.#now = options.now ?? Date.now;
  }

  // --- users ----------------------------------------------------------------------------------

  userCount(): number {
    return this.#db.select({ n: count() }).from(users).get()?.n ?? 0;
  }

  listUsers(): UserInfo[] {
    return this.#db.select().from(users).orderBy(users.username).all().map(toUserInfo);
  }

  getUser(id: string): UserInfo | undefined {
    const row = this.#db.select().from(users).where(eq(users.id, id)).get();
    return row && toUserInfo(row);
  }

  findUser(username: string): UserInfo | undefined {
    const row = this.#db.select().from(users).where(eq(users.username, username.trim())).get();
    return row && toUserInfo(row);
  }

  async createUser(input: NewUser, options: { onlyIfNoUsers?: boolean } = {}): Promise<UserInfo> {
    const username = input.username.trim();
    if (!USERNAME_PATTERN.test(username)) {
      throw new AuthError(400, 'Invalid username', {
        username: 'Use letters, digits and . _ @ - (up to 64)',
      });
    }
    const displayName = checkName('displayName', input.displayName?.trim() || username);
    checkPassword(input.password);
    const passwordHash = await hashPassword(input.password, this.#cost);

    // Checked after hashing: better-sqlite3 is synchronous, so nothing can run between the
    // checks and the insert.
    if (options.onlyIfNoUsers && this.userCount() > 0) {
      throw new AuthError(409, 'Enlighten is already set up');
    }
    if (this.#db.select().from(users).where(eq(users.username, username)).get()) {
      throw new AuthError(409, 'That username is taken', { username: 'Already in use' });
    }
    const now = this.#now();
    const row: UserRow = {
      id: randomUUID(),
      username,
      displayName,
      role: input.role,
      passwordHash,
      disabled: false,
      createdAt: now,
      updatedAt: now,
    };
    this.#db.insert(users).values(row).run();
    return toUserInfo(row);
  }

  /**
   * Change a user. Changing the role, disabling or setting a password ends the user's other
   * sessions (all of them unless `keepSession` names one to keep).
   */
  async updateUser(
    id: string,
    patch: UserPatch,
    options: { keepSession?: string } = {},
  ): Promise<UserInfo> {
    const existing = this.#db.select().from(users).where(eq(users.id, id)).get();
    if (!existing) throw new AuthError(404, 'No such user');

    const values: Partial<UserRow> = {};
    if (patch.displayName !== undefined) {
      values.displayName = checkName('displayName', patch.displayName);
    }
    if (patch.role !== undefined && patch.role !== existing.role) values.role = patch.role;
    if (patch.disabled !== undefined && patch.disabled !== existing.disabled) {
      values.disabled = patch.disabled;
    }
    if (patch.password !== undefined) {
      checkPassword(patch.password);
      values.passwordHash = await hashPassword(patch.password, this.#cost);
    }

    const losesAdmin =
      existing.role === 'admin' &&
      !existing.disabled &&
      ((values.role !== undefined && values.role !== 'admin') || values.disabled === true);
    if (losesAdmin) this.#assertAnotherAdmin(id);

    values.updatedAt = this.#now();
    this.#db.update(users).set(values).where(eq(users.id, id)).run();

    if (values.role !== undefined || values.disabled || values.passwordHash !== undefined) {
      this.endUserSessions(id, options.keepSession);
    }
    return this.getUser(id)!;
  }

  deleteUser(id: string): void {
    const existing = this.getUser(id);
    if (!existing) throw new AuthError(404, 'No such user');
    if (existing.role === 'admin' && !existing.disabled) this.#assertAnotherAdmin(id);
    this.#db.delete(users).where(eq(users.id, id)).run(); // sessions cascade
  }

  #assertAnotherAdmin(exceptId: string): void {
    const others = this.#db
      .select({ n: count() })
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.disabled, false), ne(users.id, exceptId)))
      .get();
    if (!others?.n) {
      throw new AuthError(409, 'Enlighten needs at least one active admin');
    }
  }

  /** The user, if the username and password match an enabled account. */
  async verifyLogin(username: string, password: string): Promise<UserInfo | undefined> {
    const row = this.#db.select().from(users).where(eq(users.username, username.trim())).get();
    if (!row) {
      this.#dummyHash ??= hashPassword('not a real password', this.#cost);
      await verifyPassword(password, await this.#dummyHash);
      return undefined;
    }
    const ok = await verifyPassword(password, row.passwordHash);
    return ok && !row.disabled ? toUserInfo(row) : undefined;
  }

  // --- sessions -------------------------------------------------------------------------------

  /** Start a session; returns the token for the cookie. */
  createSession(userId: string, userAgent?: string): string {
    const token = newToken();
    const now = this.#now();
    this.#db
      .insert(sessions)
      .values({
        tokenHash: hashToken(token),
        userId,
        createdAt: now,
        expiresAt: now + SESSION_TTL_MS,
        lastSeenAt: now,
        userAgent: userAgent?.slice(0, 300) ?? null,
      })
      .run();
    return token;
  }

  /** The signed-in user for a session token, extending the session; undefined if not valid. */
  resolveSession(token: string): ResolvedSession | undefined {
    return this.resolveSessionHash(hashToken(token));
  }

  resolveSessionHash(tokenHash: string): ResolvedSession | undefined {
    const now = this.#now();
    const row = this.#db
      .select()
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
      .get();
    if (!row || row.users.disabled) return undefined;
    if (now - row.sessions.lastSeenAt > SESSION_TOUCH_MS) {
      this.#db
        .update(sessions)
        .set({ lastSeenAt: now, expiresAt: now + SESSION_TTL_MS })
        .where(eq(sessions.tokenHash, tokenHash))
        .run();
    }
    return { user: toUserInfo(row.users), tokenHash };
  }

  endSession(tokenHash: string): void {
    this.#db.delete(sessions).where(eq(sessions.tokenHash, tokenHash)).run();
  }

  /** End all of a user's sessions, except optionally one (the session making the change). */
  endUserSessions(userId: string, exceptTokenHash?: string): void {
    this.#db
      .delete(sessions)
      .where(
        exceptTokenHash
          ? and(eq(sessions.userId, userId), ne(sessions.tokenHash, exceptTokenHash))
          : eq(sessions.userId, userId),
      )
      .run();
  }

  pruneExpiredSessions(): number {
    return this.#db.delete(sessions).where(lt(sessions.expiresAt, this.#now())).run().changes;
  }

  // --- panels ---------------------------------------------------------------------------------

  /** Adopt a panel; returns its record and the token to hand to the device, once. */
  createPanel(name: string, adoptedBy?: string): { panel: PanelRecord; token: string } {
    const token = newToken();
    const row: PanelRow = {
      id: randomUUID(),
      name: this.#checkPanelName(name),
      formerNames: [],
      tokenHash: hashToken(token),
      createdAt: this.#now(),
      adoptedBy: adoptedBy ?? null,
      lastSeenAt: null,
      lock: null,
      roomId: null,
    };
    this.#db.transaction((tx) => {
      this.#takePanelNames(row.id, [row.name]);
      tx.insert(panels).values(row).run();
    });
    return { panel: toPanelRecord(row), token };
  }

  listPanels(): PanelRecord[] {
    return this.#db.select().from(panels).orderBy(panels.name).all().map(toPanelRecord);
  }

  getPanel(id: string): PanelRecord | undefined {
    const row = this.#db.select().from(panels).where(eq(panels.id, id)).get();
    return row && toPanelRecord(row);
  }

  /**
   * The old name is remembered: dashboards and variables list panels by name, and must keep
   * including this one.
   */
  renamePanel(id: string, name: string): PanelRecord {
    const before = this.getPanel(id);
    if (!before) throw new AuthError(404, 'No such panel');
    const next = this.#checkPanelName(name, id);
    if (next === before.name) return before;
    const formerNames = [
      ...(before.formerNames ?? []).filter((n) => n !== before.name && n !== next),
      before.name,
    ];
    this.#db.transaction((tx) => {
      this.#takePanelNames(id, [before.name, next]);
      tx.update(panels).set({ name: next, formerNames }).where(eq(panels.id, id)).run();
    });
    return this.getPanel(id)!;
  }

  /** What locks each panel, by its id. Kept off the panel's record because it holds the PIN. */
  panelLocks(): Map<string, PanelLockConfig> {
    const rows = this.#db.select({ id: panels.id, lock: panels.lock }).from(panels).all();
    return new Map(rows.flatMap(({ id, lock }) => (lock ? [[id, lock] as const] : [])));
  }

  setPanelLock(id: string, lock: PanelLockConfig): void {
    const changes = this.#db.update(panels).set({ lock }).where(eq(panels.id, id)).run().changes;
    if (!changes) throw new AuthError(404, 'No such panel');
  }

  #checkPanelName(value: string, exceptId?: string): string {
    const name = checkName('name', value);
    const same = (other: string) => other.toLowerCase() === name.toLowerCase();
    if (this.listPanels().some((p) => p.id !== exceptId && same(p.name))) {
      throw new AuthError(400, 'That name is taken', { name: 'Another panel has this name' });
    }
    return name;
  }

  /** A name means the panel that had it last: other panels no longer answer to it. */
  #takePanelNames(id: string, names: string[]): void {
    for (const other of this.listPanels()) {
      const former = other.formerNames ?? [];
      const kept = former.filter((name) => !names.includes(name));
      if (other.id === id || kept.length === former.length) continue;
      this.#db.update(panels).set({ formerNames: kept }).where(eq(panels.id, other.id)).run();
    }
  }

  /** Remove a panel; its token stops working at once. */
  deletePanel(id: string): void {
    const changes = this.#db.delete(panels).where(eq(panels.id, id)).run().changes;
    if (!changes) throw new AuthError(404, 'No such panel');
  }

  /** The panel a token belongs to, recording that it was seen; undefined if not valid. */
  resolvePanel(token: string): PanelRecord | undefined {
    return this.resolvePanelHash(hashToken(token));
  }

  resolvePanelHash(tokenHash: string): PanelRecord | undefined {
    const row = this.#db.select().from(panels).where(eq(panels.tokenHash, tokenHash)).get();
    if (!row) return undefined;
    const now = this.#now();
    if (!row.lastSeenAt || now - row.lastSeenAt > PANEL_TOUCH_MS) {
      this.#db.update(panels).set({ lastSeenAt: now }).where(eq(panels.id, row.id)).run();
      row.lastSeenAt = now;
    }
    return toPanelRecord(row);
  }
}
