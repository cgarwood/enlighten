/** The REST API: signing in, pairing panels, and admin configuration. */
import type {
  AuthStatus,
  ConfigField,
  DeviceConfig,
  DeviceHealth,
  DeviceStatus,
  DeviceUse,
  DiscoveryStatus,
  DriverManifest,
  EntityListing,
  InstalledModule,
  PairingStatus,
  PanelInfo,
  PanelLockSettings,
  PendingPairing,
  UserInfo,
  Overview,
  Room,
  RoomInfo,
  SetupStep,
  SystemInfo,
  UserRole,
  VariableDefinitionInput,
  VariableInfo,
  Zone,
} from '@enlighten/core';
import type { HelpGuide, Issue, ResolvedDashboard } from '@enlighten/core/dashboard';

/** What powers a device, to tell one that is off from one with a problem. */
export interface DevicePowerSettings {
  /** `<device id>/<entity key>` of each. */
  poweredBy: string[];
  /** How long it may take to connect after power comes on; null for the default (120). */
  startupSeconds: number | null;
  /** Not reaching it is normal. */
  mayBeOff: boolean;
}

/** What an admin sets of a panel's lock. */
export interface PanelLockInput extends PanelLockSettings {
  /** Left out: as it was. null: none. */
  pin?: string | null;
}

export interface DeviceInfo extends DeviceHealth, DevicePowerSettings {
  id: string;
  driverId: string;
  driverName: string;
  label: string;
  enabled: boolean;
  config: DeviceConfig;
  secretsSet: string[];
  status: DeviceStatus;
  statusMessage?: string;
  entityCount: number;
  /** Its room and zone (ids), if it is in one. */
  room?: string;
  zone?: string;
}

export class ApiError extends Error {
  readonly fields: Record<string, string>;
  /** The HTTP status, when the server answered. */
  readonly status: number | undefined;

  constructor(message: string, fields: Record<string, string> = {}, status?: number) {
    super(message);
    this.fields = fields;
    this.status = status;
  }
}

let onUnauthorized: (() => void) | undefined;

/** Called when the server answers 401: the session ended or the panel was removed. */
export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

export async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  // Only send a JSON content type with a body: Fastify rejects an empty JSON body.
  const response = await fetch(path, {
    method,
    ...(signal ? { signal } : {}),
    ...(body === undefined
      ? {}
      : body instanceof Blob
        ? { body, headers: { 'content-type': 'application/octet-stream' } }
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
  const text = await response.text();
  const data = text ? (JSON.parse(text) as unknown) : undefined;
  if (response.status === 401 && !path.startsWith('/api/auth/')) onUnauthorized?.();
  if (!response.ok) {
    const error = data as { error?: string; fields?: Record<string, string> } | undefined;
    throw new ApiError(
      error?.error ?? `Request failed (${response.status})`,
      error?.fields,
      response.status,
    );
  }
  return data as T;
}

export const api = {
  authStatus: () => request<AuthStatus>('GET', '/api/auth/status'),
  setup: (body: { username: string; displayName?: string; password: string }) =>
    request<AuthStatus>('POST', '/api/auth/setup', body),
  /** First-run setup: name the site and its first room. Moves on to the devices step. */
  setupSite: (body: { siteName: string; roomName: string }) =>
    request<{ room: { id: string; name: string } }>('POST', '/api/setup/site', body),
  /** Remember the first-run setup's step; null finishes it. */
  setSetupStep: (step: SetupStep | null) => request<void>('PUT', '/api/setup/step', { step }),
  system: () => request<SystemInfo>('GET', '/api/system'),
  settings: () =>
    request<{ site: { id: string; name: string }; room: { id: string; name: string } }>(
      'GET',
      '/api/settings',
    ),
  login: (body: { username: string; password: string }) =>
    request<AuthStatus>('POST', '/api/auth/login', body),
  logout: () => request<void>('POST', '/api/auth/logout'),
  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    request<void>('POST', '/api/auth/password', body),

  startPairing: () => request<PairingStatus>('POST', '/api/pairing'),
  pairingStatus: () => request<PairingStatus>('GET', '/api/pairing'),
  pendingPairings: () => request<PendingPairing[]>('GET', '/api/pairings'),
  panels: () => request<PanelInfo[]>('GET', '/api/panels'),
  adoptPanel: (body: { code: string; name: string; lock?: PanelLockInput }) =>
    request<PanelInfo>('POST', '/api/panels', body),
  renamePanel: (id: string, name: string) =>
    request<PanelInfo>('PUT', `/api/panels/${id}`, { name }),
  /** Set or clear (null) a panel's home room. */
  setPanelRoom: (id: string, room: string | null) =>
    request<PanelInfo>('PUT', `/api/panels/${id}`, { room }),
  setPanelLock: (id: string, lock: PanelLockInput) =>
    request<PanelInfo>('PUT', `/api/panels/${id}`, { lock }),
  removePanel: (id: string) => request<void>('DELETE', `/api/panels/${id}`),

  users: () => request<UserInfo[]>('GET', '/api/users'),
  createUser: (body: {
    username: string;
    displayName?: string;
    role: UserRole;
    password: string;
  }) => request<UserInfo>('POST', '/api/users', body),
  updateUser: (
    id: string,
    body: { displayName?: string; role?: UserRole; disabled?: boolean; password?: string },
  ) => request<UserInfo>('PUT', `/api/users/${id}`, body),
  removeUser: (id: string) => request<void>('DELETE', `/api/users/${id}`),

  drivers: () => request<DriverManifest[]>('GET', '/api/drivers'),
  /** The settings form of a driver, or of a device that exists. */
  driverConfigFields: (id: string) =>
    request<ConfigField[]>('GET', `/api/drivers/${encodeURIComponent(id)}/config-fields`),
  deviceConfigFields: (id: string) =>
    request<ConfigField[]>('GET', `/api/devices/${id}/config-fields`),
  /** Companion modules: `problems` says what is wrong with folders that can't be used. */
  modules: () => request<{ modules: InstalledModule[]; problems: string[] }>('GET', '/api/modules'),
  installModule: (file: File) => request<InstalledModule>('POST', '/api/modules', file),
  removeModule: (id: string) => request<void>('DELETE', `/api/modules/${encodeURIComponent(id)}`),
  devices: () => request<DeviceInfo[]>('GET', '/api/devices'),
  createDevice: (
    body: {
      driverId: string;
      label: string;
      enabled: boolean;
      config: DeviceConfig;
      secrets: Record<string, string>;
      room?: string | null;
      zone?: string | null;
    } & Partial<DevicePowerSettings>,
  ) => request<DeviceInfo>('POST', '/api/devices', body),
  updateDevice: (
    id: string,
    body: {
      label?: string;
      enabled?: boolean;
      config?: DeviceConfig;
      secrets?: Record<string, string>;
      /** Moving a device doesn't restart it. A zone implies its room; null clears. */
      room?: string | null;
      zone?: string | null;
    } & Partial<DevicePowerSettings>,
  ) => request<DeviceInfo>('PUT', `/api/devices/${id}`, body),
  /** Signing a device in to its online account (drivers with `signIn`, e.g. Spotify). */
  signInInfo: (id: string) => request<{ redirectUri: string }>('GET', `/api/devices/${id}/sign-in`),
  beginSignIn: (id: string) =>
    request<{ url: string; redirectUri: string }>('POST', `/api/devices/${id}/sign-in`),
  finishSignIn: (id: string, url: string) =>
    request<void>('POST', `/api/devices/${id}/sign-in/finish`, { url }),
  deviceUsage: (id: string) => request<DeviceUse[]>('GET', `/api/devices/${id}/usage`),
  /** Devices found on the network. */
  discovery: () => request<DiscoveryStatus>('GET', '/api/discovery'),
  setDiscovery: (enabled: boolean) =>
    request<DiscoveryStatus>('PUT', '/api/discovery', { enabled }),
  /** Ask the network now; what answers comes with `discovery-changed`. */
  searchDevices: () => request<void>('POST', '/api/discovery/search'),
  ignoreFound: (key: string) => request<DiscoveryStatus>('POST', '/api/discovery/ignore', { key }),
  unignoreFound: (key: string) =>
    request<DiscoveryStatus>('POST', '/api/discovery/unignore', { key }),
  /** Point a device that moved at the address it was seen at. */
  updateMoved: (deviceId: string, address: string) =>
    request<DeviceInfo>('POST', '/api/discovery/update', { deviceId, address }),
  deleteDevice: (id: string) => request<void>('DELETE', `/api/devices/${id}`),

  /** Every entity with its friendly name, room and zone, and the rooms and zones in order. */
  entities: () =>
    request<{ rooms: Room[]; zones: Zone[]; entities: EntityListing[] }>('GET', '/api/entities'),
  /** `null` or `""` clears the name, room or zone; a part left out stays as it is. */
  setEntityLabel: (
    id: string,
    body: { name?: string | null; room?: string | null; zone?: string | null },
  ) => request<unknown>('PUT', `/api/entities/${encodeURIComponent(id)}`, body),

  /** Rooms in order, each with its zones and quick actions. */
  rooms: () => request<RoomInfo[]>('GET', '/api/rooms'),
  createRoom: (name: string) => request<Room>('POST', '/api/rooms', { name }),
  updateRoom: (id: string, body: { name?: string; quickActions?: string[] }) =>
    request<Room>('PUT', `/api/rooms/${encodeURIComponent(id)}`, body),
  removeRoom: (id: string) => request<void>('DELETE', `/api/rooms/${encodeURIComponent(id)}`),
  orderRooms: (ids: string[]) => request<Room[]>('POST', '/api/rooms/order', { ids }),
  createZone: (room: string, name: string) =>
    request<Zone>('POST', `/api/rooms/${encodeURIComponent(room)}/zones`, { name }),
  renameZone: (id: string, name: string) => request<Zone>('PUT', `/api/zones/${id}`, { name }),
  removeZone: (id: string) => request<void>('DELETE', `/api/zones/${id}`),
  orderZones: (room: string, ids: string[]) =>
    request<Zone[]>('POST', `/api/rooms/${encodeURIComponent(room)}/zones/order`, { ids }),
  /** The building overview: every room's devices, entities, routines and lock. */
  overview: () => request<Overview>('GET', '/api/overview'),

  /** Enlighten's own variables, in order, with their values. */
  variables: () => request<VariableInfo[]>('GET', '/api/variables'),
  createVariable: (body: VariableDefinitionInput) =>
    request<VariableInfo>('POST', '/api/variables', body),
  /** Change a definition, possibly its id; the value is kept where it still fits. */
  updateVariable: (id: string, body: VariableDefinitionInput) =>
    request<VariableInfo>('PUT', `/api/variables/${id}`, body),
  removeVariable: (id: string) => request<void>('DELETE', `/api/variables/${id}`),
  orderVariables: (ids: string[]) =>
    request<VariableInfo[]>('POST', '/api/variables/order', { ids }),
  variableUsage: (id: string) => request<DeviceUse[]>('GET', `/api/variables/${id}/usage`),

  /** One help topic, as the guide of a step someone does by hand. */
  helpGuide: (topic: string) =>
    request<HelpGuide>('GET', `/api/help/${topic.split('/').map(encodeURIComponent).join('/')}`),

  dashboards: () => request<DashboardSummary[]>('GET', '/api/dashboards'),
  dashboard: (id: string, signal?: AbortSignal) =>
    request<ResolvedDashboard>(
      'GET',
      `/api/dashboards/${encodeURIComponent(id)}`,
      undefined,
      signal,
    ),
  /** Resolves if the PIN opens this panel; throws (403) if it doesn't. */
  unlockPanel: (pin: string) => request<void>('POST', '/api/panel/unlock', { pin }),
  /** End what the PIN opened early. */
  lockPanel: () => request<void>('POST', '/api/panel/lock'),
  dashboardIssues: () =>
    request<{ issues: Issue[]; loadedAt: number }>('GET', '/api/dashboards/issues'),
  automations: () => request<AutomationList>('GET', '/api/automations'),
};

export interface AutomationSummary {
  key: string;
  kind: 'automation' | 'script' | 'scene' | 'checklist';
  id: string;
  name: string;
  description?: string;
  file: string;
  entityId: string;
}

export interface AutomationList {
  items: AutomationSummary[];
  /** The time zone the server runs time triggers in, e.g. "America/New_York". */
  timeZone: string;
  issues: Issue[];
  loadedAt: number;
}

export interface DashboardSummary {
  id: string;
  title: string;
  icon?: string;
  /** The room it is for, if its file says. */
  room?: { id: string; name: string };
}
