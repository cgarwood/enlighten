/**
 * Who is using this browser: a signed-in person, an adopted panel, or nobody yet.
 *
 * The cookies that prove it are HttpOnly, so the page can't see them; it asks the server.
 */
import { computed, reactive, readonly } from 'vue';
import type { AuthStatus, Principal, SetupStep } from '@enlighten/core';
import { api, setUnauthorizedHandler } from './api.ts';

interface AuthState {
  loaded: boolean;
  setupRequired: boolean;
  /** Where the first-run setup is, for an admin, until it is finished. */
  setupStep: SetupStep | undefined;
  principal: Principal | null;
}

const state = reactive<AuthState>({
  loaded: false,
  setupRequired: false,
  setupStep: undefined,
  principal: null,
});
export const auth = readonly(state);

export const currentUser = computed(() =>
  state.principal?.kind === 'user' ? state.principal.user : undefined,
);
export const isAdmin = computed(() => currentUser.value?.role === 'admin');
export const isPanel = computed(() => state.principal?.kind === 'panel');

function apply(status: AuthStatus): void {
  state.setupRequired = status.setupRequired;
  state.setupStep = status.setupStep;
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
  username: string;
  displayName?: string;
  password: string;
}): Promise<void> {
  apply(await api.setup(input));
}

/** Name the site and its first room, then go on to the devices step. */
export async function setUpSite(input: { siteName: string; roomName: string }): Promise<void> {
  await api.setupSite(input);
  state.setupStep = 'devices';
}

/** Go to a step of the first-run setup; null finishes it. */
export async function goToSetupStep(step: SetupStep | null): Promise<void> {
  await api.setSetupStep(step);
  state.setupStep = step ?? undefined;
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
