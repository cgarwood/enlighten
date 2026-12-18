/**
 * People and panels: who can use Enlighten, as seen by the REST API and the web app.
 *
 * People sign in with a username and password. Wall panels never sign in: an admin adopts
 * them once with a pairing code, and they keep a long-lived token.
 */

export const UserRoles = ['admin', 'technician'] as const;
/** `admin` can configure everything; `technician` can run panels. */
export type UserRole = (typeof UserRoles)[number];

export const USERNAME_PATTERN = /^[a-zA-Z0-9._@-]{1,64}$/;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 256;

export interface UserInfo {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  /** A disabled user can't sign in, and their sessions end. */
  disabled: boolean;
  createdAt: number;
  updatedAt: number;
}

/** An adopted wall panel (tablet or kiosk). */
export interface PanelInfo {
  id: string;
  name: string;
  createdAt: number;
  /** User id of the admin who adopted it. */
  adoptedBy?: string;
  lastSeenAt?: number;
  /** Whether it has a live connection right now. */
  connected: boolean;
}

/** A tablet waiting to be adopted. The code is shown only on the tablet itself. */
export interface PendingPairing {
  ip: string;
  userAgent: string;
  createdAt: number;
  expiresAt: number;
}

/** Who a request or connection belongs to. */
export type Principal =
  { kind: 'user'; user: UserInfo } | { kind: 'panel'; panel: { id: string; name: string } };

/** `GET /api/auth/status`. */
export interface AuthStatus {
  /** True until the first admin account exists. */
  setupRequired: boolean;
  principal: Principal | null;
}

/** `GET /api/pairing`, polled by a tablet that is waiting to be adopted. */
export type PairingStatus =
  | { status: 'pending'; code: string; expiresAt: number }
  | { status: 'adopted'; panel: { id: string; name: string } }
  | { status: 'expired' };

/** The person or panel behind a command, for logs and the audit trail. */
export interface Actor {
  kind: 'user' | 'panel';
  id: string;
  name: string;
}
