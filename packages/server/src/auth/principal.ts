/**
 * Who is on the other end of a request or WebSocket, and keeping open connections honest:
 * when a session ends or a panel is removed, its connections close at once.
 */
import type { Actor, Principal, UserInfo } from '@enlighten/core';
import type { AuthStore, PanelRecord } from './auth-store.ts';

/** A signed-in person or an adopted panel, with the token hash that proves it. */
export type AuthPrincipal =
  | { kind: 'user'; user: UserInfo; tokenHash: string }
  | { kind: 'panel'; panel: PanelRecord; tokenHash: string };

/** What the client is told about itself. */
export function publicPrincipal(principal: AuthPrincipal): Principal {
  return principal.kind === 'user'
    ? { kind: 'user', user: principal.user }
    : {
        kind: 'panel',
        panel: {
          id: principal.panel.id,
          name: principal.panel.name,
          ...(principal.panel.room ? { room: principal.panel.room } : {}),
        },
      };
}

export function actorOf(principal: AuthPrincipal): Actor {
  return principal.kind === 'user'
    ? { kind: 'user', id: principal.user.id, name: principal.user.username }
    : { kind: 'panel', id: principal.panel.id, name: principal.panel.name };
}

/** Look a principal up again by its token hash; undefined if it is no longer valid. */
export function refresh(auth: AuthStore, principal: AuthPrincipal): AuthPrincipal | undefined {
  if (principal.kind === 'user') {
    const session = auth.resolveSessionHash(principal.tokenHash);
    // A role change ends sessions, so a still-valid session still has its role.
    return session && { kind: 'user', user: session.user, tokenHash: session.tokenHash };
  }
  const panel = auth.resolvePanelHash(principal.tokenHash);
  return panel && { kind: 'panel', panel, tokenHash: principal.tokenHash };
}

/** WebSocket close code for "no longer signed in": the client should check its sign-in. */
export const CLOSE_UNAUTHORIZED = 4401;

interface Connection {
  principal: AuthPrincipal;
  close(code: number, reason: string): void;
}

export class ConnectionRegistry {
  readonly #auth: AuthStore;
  readonly #connections = new Set<Connection>();

  constructor(auth: AuthStore) {
    this.#auth = auth;
  }

  /** Track a connection; returns a function to call when it closes. */
  add(connection: Connection): () => void {
    this.#connections.add(connection);
    return () => this.#connections.delete(connection);
  }

  /** Close every connection whose session or panel is no longer valid. */
  revalidate(): void {
    for (const connection of this.#connections) {
      if (!refresh(this.#auth, connection.principal)) {
        this.#connections.delete(connection);
        connection.close(CLOSE_UNAUTHORIZED, 'Signed out');
      }
    }
  }

  connectedPanelIds(): Set<string> {
    const ids = new Set<string>();
    for (const { principal } of this.#connections) {
      if (principal.kind === 'panel') ids.add(principal.panel.id);
    }
    return ids;
  }
}
