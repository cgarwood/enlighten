/**
 * The browser's live connection to the server: one WebSocket, reconnected automatically,
 * holding the state of every subscribed entity.
 *
 * Commands are optimistic but honest: a control shows the value it asked for, marked pending,
 * until the server reports a state that matches. If the device refuses, or nothing matching
 * arrives within a few seconds, the control returns to the real state and shows an error.
 *
 * A connection can also die without closing (Wi-Fi drops, a tablet sleeps), and the browser may
 * not notice for minutes while old values look live. So the server is asked for a sign of life
 * regularly and on waking, and a connection that stays silent is replaced.
 */
import { reactive, readonly, shallowReactive } from 'vue';
import {
  CAPABILITIES,
  PROTOCOL_VERSION,
  WEBSOCKET_PATH,
  type BrowseResult,
  type CapabilityType,
  type ClientMessage,
  type Command,
  type CommandError,
  type DeviceHealth,
  type DeviceStatus,
  type EntitySnapshot,
  type NamedId,
  type PanelLockState,
  type ServerMessage,
} from '@enlighten/core';
import { signedOutByServer } from './auth.ts';

/**
 * `idle`: not connected on purpose (signed out); `connecting`: for the first time;
 * `disconnected`: lost or failed, and trying again until it works.
 */
export type ConnectionState = 'idle' | 'connecting' | 'connected' | 'disconnected';

/** The server closes with this when the session ends or the panel is removed. */
const CLOSE_UNAUTHORIZED = 4401;

export interface Pending {
  /** The value the control should show while waiting. */
  target: unknown;
  /** True once the confirmed state matches. */
  confirmedBy: (state: unknown) => boolean;
  commandId: string;
  /** Set when the server accepted the command; confirmation still pending. */
  accepted: boolean;
}

export interface CommandFailure {
  message: string;
  commandId: string;
  at: number;
}

const CONFIRM_TIMEOUT_MS = 4_000;
const PING_INTERVAL_MS = 10_000;
/** How long the server may stay silent after being asked something, or when connecting. */
const ANSWER_TIMEOUT_MS = 8_000;
/** The same when the tablet wakes or its network returns: someone is probably waiting. */
const WAKE_TIMEOUT_MS = 3_000;

const key = (entityId: string, capability: string) => `${entityId}#${capability}`;

interface LiveState {
  connection: ConnectionState;
  site: NamedId | undefined;
  room: NamedId | undefined;
  entities: Map<string, EntitySnapshot>;
  devices: Map<string, { status: DeviceStatus; message?: string } & DeviceHealth>;
  pending: Map<string, Pending>;
  failures: Map<string, CommandFailure>;
  /** Goes up each time the server says dashboard config changed. */
  dashboardsVersion: number;
  /** Goes up each time an admin changes friendly names or rooms. */
  labelsVersion: number;
  /** This panel's lock (a person is never locked). */
  panelLock: PanelLockState;
  /** Goes up each time some panel locks or opens. */
  panelLocksVersion: number;
  /** Entities this panel or person may look at but not change, with why ("Admins only"). */
  readOnly: Map<string, string>;
  /** Goes up each time an admin changes the variables' definitions. */
  variablesVersion: number;
  /** Goes up each time devices are found on the network, or go. */
  discoveryVersion: number;
}

const state = reactive<LiveState>({
  connection: 'idle',
  site: undefined,
  room: undefined,
  entities: new Map(),
  devices: new Map(),
  pending: new Map(),
  failures: new Map(),
  dashboardsVersion: 0,
  labelsVersion: 0,
  panelLock: { locked: false },
  panelLocksVersion: 0,
  readOnly: new Map(),
  variablesVersion: 0,
  discoveryVersion: 0,
});

/**
 * Latest telemetry frame per entity. Shallow so 20 updates a second per meter don't run deep
 * reactivity; components read it in an animation frame loop.
 */
export const telemetry = shallowReactive(new Map<string, number[]>());

let socket: WebSocket | undefined;
/** Whether we want to be connected; false after `disconnect()` or a sign-out. */
let wanted = false;
let reconnectDelay = 500;
let reconnectTimer: number | undefined;
let pingTimer: number | undefined;
let answerTimer: number | undefined;
/** When the connection is given up unless the server says something first. */
let answerDue = Infinity;
let listeningForWake = false;
/** The server's config version last heard of. */
let configVersion: string | undefined;
/** What was asked for in each `subscribe` whose snapshot hasn't come yet, oldest first. */
let snapshotsDue: (string[] | '*')[] = [];
let nextId = 1;
let subscriptions = new Set<string>();
let subscribedAll = false;
let telemetrySubscriptions = new Set<string>();
const confirmTimers = new Map<string, number>();
const pingsSent = new Map<string, number>();
/** Browse requests waiting for their answer, by request id. */
const browses = new Map<
  string,
  { resolve: (result: BrowseResult) => void; reject: (error: Error) => void; timer: number }
>();
const BROWSE_TIMEOUT_MS = 15_000;

/** Server time minus browser time, in ms. Used to display clocks. */
let serverOffset = 0;
export const serverNow = () => Date.now() + serverOffset;

function send(message: ClientMessage): void {
  if (socket?.readyState !== WebSocket.OPEN) return;
  if (message.type === 'subscribe') snapshotsDue.push(message.entities);
  socket.send(JSON.stringify(message));
}

function socketUrl(): string {
  const url = new URL(WEBSOCKET_PATH, window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}

export function connect(): void {
  wanted = true;
  window.clearTimeout(reconnectTimer);
  if (socket) return;
  if (!listeningForWake) {
    listeningForWake = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') wake();
    });
    window.addEventListener('pageshow', wake);
    window.addEventListener('online', wake);
  }
  if (state.connection === 'idle') state.connection = 'connecting';
  const ws = new WebSocket(socketUrl());
  socket = ws;
  snapshotsDue = [];
  // On a dead network a connection attempt can hang for minutes too.
  expectAnswer(ANSWER_TIMEOUT_MS);

  ws.onopen = () => {
    if (socket !== ws) return;
    reconnectDelay = 500;
    send({ type: 'hello', protocol: PROTOCOL_VERSION, client: { name: navigator.userAgent } });
    if (subscribedAll) send({ type: 'subscribe', entities: '*' });
    else if (subscriptions.size > 0) send({ type: 'subscribe', entities: [...subscriptions] });
    if (telemetrySubscriptions.size > 0) {
      send({ type: 'telemetry-subscribe', entities: [...telemetrySubscriptions], maxRateHz: 20 });
    }
    pingTimer = window.setInterval(() => ping(), PING_INTERVAL_MS);
    ping();
  };

  // Both ignore a socket we already let go of (disconnect, or given up on as dead).
  ws.onmessage = (event) => {
    if (socket !== ws) return;
    stopWaiting();
    receive(JSON.parse(String(event.data)) as ServerMessage);
  };
  ws.onclose = (event) => {
    if (socket === ws) lost(event.code);
  };
}

/** The connection closed, or is as good as closed. */
function lost(code?: number): void {
  stopWaiting();
  window.clearInterval(pingTimer);
  socket = undefined;
  pingsSent.clear();
  telemetry.clear();
  // Nothing in flight can be confirmed any more.
  for (const [k, p] of state.pending) fail(k, p.commandId, 'Connection lost');
  for (const id of [...browses.keys()]) finishBrowse(id, new Error('Connection lost'));
  if (code === CLOSE_UNAUTHORIZED) {
    wanted = false;
    signedOutByServer();
  }
  if (!wanted) {
    reset();
    return;
  }
  state.connection = 'disconnected';
  reconnectTimer = window.setTimeout(connect, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, 5_000);
}

/** Give the connection up unless the server says something, anything, within this time. */
function expectAnswer(timeoutMs: number): void {
  const due = Date.now() + timeoutMs;
  if (due >= answerDue) return;
  window.clearTimeout(answerTimer);
  answerDue = due;
  answerTimer = window.setTimeout(() => {
    const ws = socket;
    const late = Date.now() - due;
    stopWaiting();
    // The tablet slept meanwhile, so the answer may be here, unread: ask again.
    if (late > 2_000 && ws?.readyState === WebSocket.OPEN) {
      ping(WAKE_TIMEOUT_MS);
      return;
    }
    lost();
    // Can take minutes to finish on a dead connection, so nothing waits for it.
    ws?.close();
  }, timeoutMs);
}

function stopWaiting(): void {
  window.clearTimeout(answerTimer);
  answerDue = Infinity;
}

/** The tablet woke up, or its network came back. */
function wake(): void {
  if (!wanted) return;
  if (socket) ping(WAKE_TIMEOUT_MS);
  else connect();
}

/** Close the connection and forget what it showed, e.g. on sign-out. */
export function disconnect(): void {
  wanted = false;
  window.clearTimeout(reconnectTimer);
  window.clearInterval(pingTimer);
  stopWaiting();
  const ws = socket;
  socket = undefined;
  ws?.close();
  reset();
}

function reset(): void {
  state.connection = 'idle';
  state.entities.clear();
  state.devices.clear();
  state.pending.clear();
  state.failures.clear();
  state.panelLock = { locked: false };
  state.readOnly.clear();
  telemetry.clear();
}

/** Reconnect now instead of waiting for the backoff. */
export function reconnectNow(): void {
  if (wanted && !socket) connect();
}

function ping(timeoutMs = ANSWER_TIMEOUT_MS): void {
  if (socket?.readyState !== WebSocket.OPEN) return;
  const id = `p${nextId++}`;
  pingsSent.set(id, Date.now());
  expectAnswer(timeoutMs);
  send({ type: 'ping', id });
}

/** Take a snapshot, and drop entities that were asked for but no longer exist. */
function applySnapshot(entities: EntitySnapshot[]): void {
  const present = new Set<string>(entities.map((snapshot) => snapshot.definition.id));
  const asked = snapshotsDue.shift() ?? [];
  for (const id of asked === '*' ? [...state.entities.keys()] : asked) {
    if (!present.has(id)) state.entities.delete(id);
  }
  for (const snapshot of entities) state.entities.set(snapshot.definition.id, snapshot);
}

function receive(message: ServerMessage): void {
  switch (message.type) {
    case 'welcome':
      state.connection = 'connected';
      state.site = message.site;
      state.room = message.room;
      serverOffset = message.serverTime - Date.now();
      // Only changes are sent, so statuses from before may be out of date.
      state.devices.clear();
      // Sent after welcome only when there are any.
      state.readOnly.clear();
      if (configVersion !== undefined && configVersion !== message.configVersion) {
        state.dashboardsVersion++;
      }
      configVersion = message.configVersion;
      return;
    case 'pong': {
      const sent = pingsSent.get(message.id);
      pingsSent.delete(message.id);
      if (sent !== undefined) {
        const now = Date.now();
        serverOffset = message.serverTime + (now - sent) / 2 - now;
      }
      return;
    }
    case 'snapshot':
      applySnapshot(message.entities);
      return;
    case 'entities':
      for (const snapshot of message.upsert) state.entities.set(snapshot.definition.id, snapshot);
      for (const id of message.remove) state.entities.delete(id);
      return;
    case 'state': {
      const entity = state.entities.get(message.entityId);
      if (!entity) return;
      (entity.state as Record<string, unknown>)[message.capability] = message.state;
      const k = key(message.entityId, message.capability);
      const pending = state.pending.get(k);
      if (pending?.confirmedBy(message.state)) settle(k);
      return;
    }
    case 'availability':
      for (const [id, availability] of Object.entries(message.entities)) {
        const entity = state.entities.get(id);
        if (entity) entity.availability = availability;
      }
      return;
    case 'device-status': {
      const { type: _type, deviceId, ...device } = message;
      state.devices.set(deviceId, device);
      return;
    }
    case 'telemetry':
      for (const frame of message.frames) telemetry.set(frame.entityId, frame.values);
      return;
    case 'command-result': {
      const entry = [...state.pending.entries()].find(([, p]) => p.commandId === message.id);
      if (!entry) return;
      const [k, pending] = entry;
      if (!message.ok) {
        fail(k, message.id, message.error.message);
        return;
      }
      pending.accepted = true;
      // The state may already match (e.g. muting a muted channel): nothing more will arrive.
      const [entityId, capability] = k.split('#') as [string, string];
      const current = (
        state.entities.get(entityId)?.state as Record<string, unknown> | undefined
      )?.[capability];
      if (current !== undefined && pending.confirmedBy(current)) settle(k);
      // A momentary action (trigger, browse) has no state to wait for.
      else if (CAPABILITIES[capability as CapabilityType]?.kind === 'momentary') settle(k);
      return;
    }
    case 'browse-result':
      finishBrowse(message.id, message.ok ? message.result : new Error(message.error.message));
      return;
    case 'dashboards-changed':
      configVersion = message.configVersion;
      state.dashboardsVersion++;
      return;
    case 'entity-labels-changed':
      state.labelsVersion++;
      return;
    case 'lock':
      {
        const { type: _type, ...lock } = message;
        state.panelLock = lock;
      }
      return;
    case 'panel-locks-changed':
      state.panelLocksVersion++;
      return;
    case 'read-only':
      state.readOnly = new Map(Object.entries(message.entities));
      return;
    case 'names-changed':
      state.site = message.site;
      state.room = message.room;
      return;
    case 'variables-changed':
      state.variablesVersion++;
      return;
    case 'discovery-changed':
      state.discoveryVersion++;
      return;
    case 'error':
      // It may have refused a subscribe, so snapshots can't be matched to what's still due.
      snapshotsDue = [];
      console.warn(`Server: ${message.message}`);
      return;
  }
}

function settle(k: string): void {
  state.pending.delete(k);
  window.clearTimeout(confirmTimers.get(k));
  confirmTimers.delete(k);
}

function fail(k: string, commandId: string, message: string): void {
  if (state.pending.get(k)?.commandId !== commandId) return;
  settle(k);
  state.failures.set(k, { message, commandId, at: Date.now() });
  window.setTimeout(() => {
    if (state.failures.get(k)?.commandId === commandId) state.failures.delete(k);
  }, 4_000);
}

/** Receive the state of these entities, now and as it changes. */
export function subscribe(entityIds: string[] | '*'): void {
  if (entityIds === '*') {
    subscribedAll = true;
    send({ type: 'subscribe', entities: '*' });
    return;
  }
  const fresh = entityIds.filter((id) => !subscriptions.has(id));
  if (fresh.length === 0) return;
  subscriptions = new Set([...subscriptions, ...fresh]);
  if (!subscribedAll) send({ type: 'subscribe', entities: fresh });
}

/** Receive telemetry (e.g. meters) for these entities. */
export function subscribeTelemetry(entityIds: string[]): void {
  const fresh = entityIds.filter((id) => !telemetrySubscriptions.has(id));
  if (fresh.length === 0) return;
  telemetrySubscriptions = new Set([...telemetrySubscriptions, ...fresh]);
  send({ type: 'telemetry-subscribe', entities: fresh, maxRateHz: 20 });
}

export interface SendOptions {
  /** The value to show while pending; also what confirms the command if `confirmedBy` is omitted. */
  target?: unknown;
  confirmedBy?: (state: unknown) => boolean;
}

/** Send a command and track it until the device confirms it. Returns the command's id. */
export function sendCommand(command: Command, options: SendOptions = {}): string {
  const k = key(command.entityId, command.capability);
  const id = `c${nextId++}`;
  window.clearTimeout(confirmTimers.get(k));
  state.failures.delete(k);
  state.pending.set(k, {
    target: options.target,
    confirmedBy: options.confirmedBy ?? (() => true),
    commandId: id,
    accepted: false,
  });
  confirmTimers.set(
    k,
    window.setTimeout(
      () => fail(k, id, 'The device did not confirm the change'),
      CONFIRM_TIMEOUT_MS,
    ),
  );
  // Nothing is queued: a command that goes out minutes later would surprise everyone.
  if (socket?.readyState !== WebSocket.OPEN) fail(k, id, 'Not connected to the server');
  else send({ type: 'command', id, command });
  return id;
}

function finishBrowse(id: string, outcome: BrowseResult | Error): void {
  const waiting = browses.get(id);
  if (!waiting) return;
  browses.delete(id);
  window.clearTimeout(waiting.timer);
  if (outcome instanceof Error) waiting.reject(outcome);
  else waiting.resolve(outcome);
}

/**
 * Read one level of a `browse` entity's tree; `path` null for the top level. `query` searches a
 * level that offers `search`.
 */
export function browse(
  entityId: string,
  path: string | null,
  query?: string,
): Promise<BrowseResult> {
  if (socket?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Not connected'));
  const id = `b${nextId++}`;
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(
      () => finishBrowse(id, new Error('The device did not answer')),
      BROWSE_TIMEOUT_MS,
    );
    browses.set(id, { resolve, reject, timer });
    send({ type: 'browse', id, entityId, path, ...(query ? { query } : {}) });
  });
}

export function pendingFor(entityId: string, capability: CapabilityType): Pending | undefined {
  return state.pending.get(key(entityId, capability));
}

export function failureFor(
  entityId: string,
  capability: CapabilityType,
): CommandFailure | undefined {
  return state.failures.get(key(entityId, capability));
}

export const live = readonly(state);
export type { CommandError };
