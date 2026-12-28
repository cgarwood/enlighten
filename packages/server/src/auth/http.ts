/**
 * Sign-in, setup, panel adoption and user management over HTTP, and the access check that
 * every request passes through.
 *
 * Access is denied by default: an `/api/` route (or the WebSocket) is admin-only unless it sets
 * `config.access` to something else. People are identified by a session cookie, panels by a
 * panel cookie; both are HttpOnly, so page scripts can't read them.
 *
 * Browsers send cookies with requests made from other pages on the same host (another port is
 * the same "site"), so state-changing requests and WebSocket upgrades that carry an `Origin`
 * header must come from this server's own origin, or one listed in `trustedOrigins`.
 */
import fastifyCookie from '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  MAX_RELOCK_MINUTES,
  PASSWORD_MAX_LENGTH,
  UserRoles,
  WEBSOCKET_PATH,
  type AuthStatus,
  type PairingStatus,
  type PanelInfo,
  type PanelLockInfo,
  type SetupStep,
  type UserInfo,
} from '@enlighten/core';
import { PowerSourceRef } from '../db/config-store.ts';
import type { Logger } from '../logger.ts';
import { AuthError, SESSION_TTL_MS, type AuthStore } from './auth-store.ts';
import { PAIRING_TTL_MS, type PairingManager } from './pairing.ts';
import { publicPrincipal, type AuthPrincipal, type ConnectionRegistry } from './principal.ts';
import { RateLimiter } from './rate-limit.ts';
import { hashToken } from './secrets.ts';

/** Who may use a route. */
export type Access = 'public' | 'signed-in' | 'user' | 'admin';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Defaults to `admin` for `/api/` routes and the WebSocket, `public` for the web app. */
    access?: Access;
  }
  interface FastifyRequest {
    principal: AuthPrincipal | null;
  }
}

export const SESSION_COOKIE = 'enlighten_session';
export const PANEL_COOKIE = 'enlighten_panel';
export const PAIRING_COOKIE = 'enlighten_pairing';
/** Browsers cap cookie lifetimes at about 400 days; the panel cookie is renewed on each load. */
const PANEL_COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;

const LoginBody = z.strictObject({
  username: z.string().max(64),
  password: z.string().max(PASSWORD_MAX_LENGTH),
});
const SetupBody = z.strictObject({
  username: z.string(),
  displayName: z.string().optional(),
  password: z.string(),
});
const PasswordBody = z.strictObject({
  currentPassword: z.string().max(PASSWORD_MAX_LENGTH),
  newPassword: z.string(),
});
const LockBody = z.strictObject({
  /** What locks it: `<device id>/<entity key>` being in a state; null for never. */
  when: z
    .strictObject({ entity: PowerSourceRef, is: z.union([z.boolean(), z.string().max(200)]) })
    .nullable(),
  /** Left out: as it was. null: none. */
  pin: z
    .string()
    .regex(/^\d{4,8}$/)
    .nullable()
    .optional(),
  relockMinutes: z.number().int().min(1).max(MAX_RELOCK_MINUTES).nullable().optional(),
});
export type PanelLockInput = z.infer<typeof LockBody>;

const AdoptBody = z.strictObject({
  code: z.string().max(32),
  name: z.string(),
  lock: LockBody.optional(),
});
const PanelPatchBody = z.strictObject({
  name: z.string().optional(),
  /** Its home room's id, or null for none. */
  room: z.string().nullable().optional(),
  lock: LockBody.optional(),
});
const UserCreateBody = z.strictObject({
  username: z.string(),
  displayName: z.string().optional(),
  role: z.enum(UserRoles),
  password: z.string(),
});
const UserPatchBody = z.strictObject({
  displayName: z.string().optional(),
  role: z.enum(UserRoles).optional(),
  disabled: z.boolean().optional(),
  password: z.string().optional(),
});

export interface AuthRoutesOptions {
  auth: AuthStore;
  pairing: PairingManager;
  connections: ConnectionRegistry;
  /** Where the first-run setup is, until it is finished or skipped. */
  setupStep: () => SetupStep | undefined;
  /** The first admin account was just created. */
  onFirstAdmin?: () => void;
  /** Other origins allowed to make state-changing requests (e.g. a reverse proxy's). */
  trustedOrigins?: string[];
  /**
   * Set or clear a panel's home room; throws an error with a `statusCode` when the room or
   * panel isn't there.
   */
  placePanel?: (id: string, room: string | null) => void;
  /** Panels' locks (see panel-locks.ts). */
  locks?: {
    info(id: string): PanelLockInfo | undefined;
    /** Throws an AuthError if a panel (this one, if it is there already) can't be locked so. */
    validate(input: PanelLockInput, id?: string): void;
    set(id: string, input: PanelLockInput): void;
  };
  log: Logger;
}

function badRequest(reply: FastifyReply, error: z.ZodError) {
  return reply.code(400).send({ error: 'Invalid request', details: z.prettifyError(error) });
}

function authError(reply: FastifyReply, error: unknown) {
  if (error instanceof AuthError) {
    return reply
      .code(error.statusCode)
      .send({ error: error.message, ...(error.fields ? { fields: error.fields } : {}) });
  }
  throw error;
}

function cookieOptions(request: FastifyRequest, maxAgeSeconds: number) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: request.protocol === 'https',
    maxAge: maxAgeSeconds,
  };
}

/**
 * Whether the access check applies to a request. This goes by the route the router matched, not
 * the URL as sent: the router decodes URLs, so `/%61pi/users` and `http://host/api/users` reach
 * the `/api/users` route too. A URL that matches no route has nothing to protect, but unknown
 * `/api/` paths still answer 401 rather than reveal which routes exist.
 */
function needsAuth(request: FastifyRequest): boolean {
  const path = request.routeOptions.url ?? request.url.split('?', 1)[0]!;
  return path.startsWith('/api/') || path === WEBSOCKET_PATH;
}

export async function registerAuth(app: FastifyInstance, options: AuthRoutesOptions) {
  const { auth, pairing, connections, log } = options;
  const trusted = new Set(options.trustedOrigins ?? []);
  const signInLimiter = new RateLimiter({ limit: 10, windowMs: 15 * 60 * 1000 });
  const pairingLimiter = new RateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 });

  await app.register(fastifyCookie);
  app.decorateRequest('principal', null);

  function originAllowed(request: FastifyRequest): boolean {
    const safe = request.method === 'GET' || request.method === 'HEAD';
    const upgrade = request.headers.upgrade?.toLowerCase() === 'websocket';
    if (safe && !upgrade) return true;
    const origin = request.headers.origin;
    if (origin === undefined) return true; // not a browser: it has to bring its own cookie
    if (trusted.has(origin)) return true;
    try {
      return new URL(origin).host === request.headers.host;
    } catch {
      return false;
    }
  }

  function resolvePrincipal(request: FastifyRequest): AuthPrincipal | null {
    const sessionToken = request.cookies[SESSION_COOKIE];
    if (sessionToken) {
      const session = auth.resolveSession(sessionToken);
      if (session) return { kind: 'user', user: session.user, tokenHash: session.tokenHash };
    }
    const panelToken = request.cookies[PANEL_COOKIE];
    if (panelToken) {
      const panel = auth.resolvePanel(panelToken);
      if (panel) return { kind: 'panel', panel, tokenHash: hashToken(panelToken) };
    }
    return null;
  }

  app.addHook('onRequest', async (request, reply) => {
    if (!needsAuth(request)) return;
    if (!originAllowed(request)) {
      return reply.code(403).send({ error: 'Request from another site refused' });
    }
    request.principal = resolvePrincipal(request);

    const access = request.routeOptions.config.access ?? 'admin';
    const principal = request.principal;
    if (access === 'public') return;
    if (!principal) return reply.code(401).send({ error: 'Sign in first' });
    if (access === 'signed-in') return;
    if (principal.kind !== 'user') return reply.code(403).send({ error: 'Not allowed' });
    if (access === 'admin' && principal.user.role !== 'admin') {
      return reply.code(403).send({ error: 'Only admins can do that' });
    }
  });

  /** The signed-in user; only for routes whose access guarantees one. */
  const userOf = (request: FastifyRequest) => {
    if (request.principal?.kind !== 'user') throw new Error('route needs a signed-in user');
    return request.principal;
  };

  function startSession(request: FastifyRequest, reply: FastifyReply, userId: string): void {
    if (request.principal?.kind === 'user') auth.endSession(request.principal.tokenHash);
    const token = auth.createSession(userId, request.headers['user-agent']);
    reply.setCookie(SESSION_COOKIE, token, cookieOptions(request, SESSION_TTL_MS / 1000));
  }

  /** The status of someone signed in. Only admins hear about an unfinished setup. */
  function userStatus(user: UserInfo): AuthStatus {
    const step = user.role === 'admin' ? options.setupStep() : undefined;
    return {
      setupRequired: false,
      principal: { kind: 'user', user },
      ...(step ? { setupStep: step } : {}),
    };
  }

  function tooMany(reply: FastifyReply, waitSeconds: number) {
    const minutes = Math.max(1, Math.ceil(waitSeconds / 60));
    return reply
      .code(429)
      .header('retry-after', String(waitSeconds))
      .send({ error: `Too many attempts. Try again in ${minutes} min.` });
  }

  // --- signing in -----------------------------------------------------------------------------

  app.get('/api/auth/status', { config: { access: 'public' } }, async (request, reply) => {
    const principal = request.principal;
    if (principal?.kind === 'panel') {
      // Renew the cookie so a panel in daily use never reaches its expiry.
      reply.setCookie(
        PANEL_COOKIE,
        request.cookies[PANEL_COOKIE]!,
        cookieOptions(request, PANEL_COOKIE_MAX_AGE_S),
      );
    }
    if (principal?.kind === 'user') return userStatus(principal.user);
    const status: AuthStatus = {
      setupRequired: auth.userCount() === 0,
      principal: principal ? publicPrincipal(principal) : null,
    };
    return status;
  });

  // Anyone who can reach the server may do this, once: whoever installs it does so right after
  // starting it. If someone else got there first, `cli.ts create-admin` takes it back.
  app.post('/api/auth/setup', { config: { access: 'public' } }, async (request, reply) => {
    const body = SetupBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    if (auth.userCount() > 0) {
      return reply.code(409).send({ error: 'Enlighten is already set up' });
    }
    try {
      const user = await auth.createUser({ ...body.data, role: 'admin' }, { onlyIfNoUsers: true });
      log.info(`Created the first admin account, "${user.username}", from ${request.ip}`);
      options.onFirstAdmin?.();
      startSession(request, reply, user.id);
      return reply.code(201).send(userStatus(user));
    } catch (error) {
      return authError(reply, error);
    }
  });

  app.post('/api/auth/login', { config: { access: 'public' } }, async (request, reply) => {
    const body = LoginBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const key = `login:${request.ip}`;
    const wait = signInLimiter.blocked(key);
    if (wait) return tooMany(reply, wait);
    // Counted before the slow password check, so guesses sent all at once are counted too.
    signInLimiter.hit(key);
    const user = await auth.verifyLogin(body.data.username, body.data.password);
    if (!user) {
      return reply.code(401).send({ error: 'Wrong username or password' });
    }
    signInLimiter.refund(key);
    startSession(request, reply, user.id);
    log.info(`${user.username} signed in from ${request.ip}`);
    return userStatus(user);
  });

  app.post('/api/auth/logout', { config: { access: 'public' } }, async (request, reply) => {
    if (request.principal?.kind === 'user') {
      auth.endSession(request.principal.tokenHash);
      connections.revalidate();
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.code(204).send();
  });

  app.post('/api/auth/password', { config: { access: 'user' } }, async (request, reply) => {
    const body = PasswordBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const { user, tokenHash } = userOf(request);
    const key = `login:${request.ip}`;
    const wait = signInLimiter.blocked(key);
    if (wait) return tooMany(reply, wait);
    signInLimiter.hit(key);
    if (!(await auth.verifyLogin(user.username, body.data.currentPassword))) {
      return reply.code(403).send({
        error: 'Current password is wrong',
        fields: { currentPassword: 'Wrong password' },
      });
    }
    signInLimiter.refund(key);
    try {
      await auth.updateUser(
        user.id,
        { password: body.data.newPassword },
        { keepSession: tokenHash },
      );
    } catch (error) {
      if (error instanceof AuthError && error.fields?.password) {
        return reply
          .code(400)
          .send({ error: error.message, fields: { newPassword: error.fields.password } });
      }
      return authError(reply, error);
    }
    connections.revalidate();
    return reply.code(204).send();
  });

  // --- adopting panels ------------------------------------------------------------------------

  app.post('/api/pairing', { config: { access: 'public' } }, async (request, reply) => {
    const key = request.ip;
    const wait = pairingLimiter.blocked(key);
    if (wait) return tooMany(reply, wait);
    pairingLimiter.hit(key);
    try {
      const { secret, code, expiresAt } = pairing.start({
        ip: request.ip,
        userAgent: request.headers['user-agent'] ?? '',
      });
      reply.setCookie(PAIRING_COOKIE, secret, cookieOptions(request, (2 * PAIRING_TTL_MS) / 1000));
      const status: PairingStatus = { status: 'pending', code, expiresAt };
      return reply.code(201).send(status);
    } catch (error) {
      return authError(reply, error);
    }
  });

  app.get('/api/pairing', { config: { access: 'public' } }, async (request, reply) => {
    const secret = request.cookies[PAIRING_COOKIE];
    const result = secret ? pairing.poll(secret) : ({ status: 'expired' } as const);
    if (result.status === 'pending') return result;

    reply.clearCookie(PAIRING_COOKIE, { path: '/' });
    if (result.status === 'expired') return result;
    reply.setCookie(PANEL_COOKIE, result.token, cookieOptions(request, PANEL_COOKIE_MAX_AGE_S));
    log.info(`Panel "${result.panel.name}" collected its token from ${request.ip}`);
    const status: PairingStatus = {
      status: 'adopted',
      panel: { id: result.panel.id, name: result.panel.name },
    };
    return status;
  });

  app.get('/api/pairings', async () => pairing.pending());

  const panelInfo = (): PanelInfo[] => {
    const connected = connections.connectedPanelIds();
    return auth.listPanels().map((panel) => {
      const lock = options.locks?.info(panel.id);
      return { ...panel, connected: connected.has(panel.id), ...(lock ? { lock } : {}) };
    });
  };

  app.get('/api/panels', async () => panelInfo());

  app.post('/api/panels', async (request, reply) => {
    const body = AdoptBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    try {
      const { lock } = body.data;
      if (lock) options.locks?.validate(lock);
      const panel = pairing.adopt(body.data.code, body.data.name, userOf(request).user.id);
      log.info(`${userOf(request).user.username} adopted panel "${panel.name}"`);
      if (lock) options.locks?.set(panel.id, lock);
      return reply.code(201).send(panelInfo().find((p) => p.id === panel.id));
    } catch (error) {
      return authError(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>('/api/panels/:id', async (request, reply) => {
    const body = PanelPatchBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    try {
      const { lock } = body.data;
      if (lock) options.locks?.validate(lock, request.params.id);
      if (body.data.name !== undefined) auth.renamePanel(request.params.id, body.data.name);
      if (body.data.room !== undefined) {
        if (!auth.getPanel(request.params.id)) throw new AuthError(404, 'No such panel');
        options.placePanel?.(request.params.id, body.data.room);
      }
      if (lock) options.locks?.set(request.params.id, lock);
      return panelInfo().find((p) => p.id === request.params.id);
    } catch (error) {
      const status = (error as { statusCode?: unknown }).statusCode;
      if (!(error instanceof AuthError) && typeof status === 'number' && error instanceof Error) {
        return reply.code(status).send({ error: error.message });
      }
      return authError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/panels/:id', async (request, reply) => {
    try {
      auth.deletePanel(request.params.id);
      connections.revalidate();
      return reply.code(204).send();
    } catch (error) {
      return authError(reply, error);
    }
  });

  // --- users ----------------------------------------------------------------------------------

  app.get('/api/users', async () => auth.listUsers());

  app.post('/api/users', async (request, reply) => {
    const body = UserCreateBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    try {
      const user = await auth.createUser(body.data);
      return reply.code(201).send(user);
    } catch (error) {
      return authError(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>('/api/users/:id', async (request, reply) => {
    const body = UserPatchBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const self = userOf(request);
    try {
      const patch = Object.fromEntries(
        Object.entries(body.data).filter(([, value]) => value !== undefined),
      );
      const user = await auth.updateUser(
        request.params.id,
        patch,
        // An admin changing their own password stays signed in here.
        self.user.id === request.params.id ? { keepSession: self.tokenHash } : {},
      );
      connections.revalidate();
      return user;
    } catch (error) {
      return authError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/users/:id', async (request, reply) => {
    try {
      auth.deleteUser(request.params.id);
      connections.revalidate();
      return reply.code(204).send();
    } catch (error) {
      return authError(reply, error);
    }
  });
}
