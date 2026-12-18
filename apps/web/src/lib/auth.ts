/**
 * Who is using this browser: a signed-in person, an adopted panel, or nobody yet.
 *
 * The cookies that prove it are HttpOnly, so the page can't see them; it asks the server.
 */
import { computed, reactive, readonly } from 'vue';
import type { AuthStatus, Principal } from '@enlighten/core';
import { api, setUnauthorizedHandler } from './api.ts';

interface AuthState {
  loaded: boolean;
  setupRequired: boolean;
  principal: Principal | null;
}

const state = reactive<AuthState>({ loaded: false, setupRequired: false, principal: null });
export const auth = readonly(state);

export const currentUser = computed(() =>
  state.principal?.kind === 'user' ? state.principal.user : undefined,
);
export const isAdmin = computed(() => currentUser.value?.role === 'admin');
export const isPanel = computed(() => state.principal?.kind === 'panel');

function apply(status: AuthStatus): void {
  state.setupRequired = status.setupRequired;
  state.principal = status.principal;
  state.loaded = true;
}

let inFlight: Promise<void> | undefined;

/** Ask the server who we are (again). */
export function refreshAuth(): Promise<void> {
  inFlight ??= api
    .authStatus()
    .then(apply)
    .finally(() => (inFlight = undefined));
  return inFlight;
}

export async function signIn(username: string, password: string): Promise<void> {
  apply(await api.login({ username, password }));
}

export async function setUp(input: {
  setupCode: string;
  username: string;
  displayName?: string;
  password: string;
}): Promise<void> {
  apply(await api.setup(input));
}

export async function signOut(): Promise<void> {
  await api.logout();
  // A panel that a technician signed in on goes back to being that panel.
  await refreshAuth();
}

/** Called when the server says the session or panel is no longer valid. */
export function signedOutByServer(): void {
  void refreshAuth().catch(() => {
    state.principal = null;
  });
}

setUnauthorizedHandler(signedOutByServer);
