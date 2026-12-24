/**
 * One WebSocket client. Applies the client's subscriptions to the state store's event stream,
 * runs its commands, and batches its telemetry at the rate it asked for.
 *
 * Telemetry is lossy on purpose: if the client's socket has a backlog, a telemetry batch is
 * skipped rather than queued, so meters never delay control messages such as a mute
 * confirmation.
 */
import {
  ClientMessage,
  type Actor,
  PROTOCOL_VERSION,
  type Availability,
  type EntityId,
  type EntitySnapshot,
  type ServerMessage,
  type TelemetryFrame,
} from '@enlighten/core';
import { z } from 'zod';
import type { CommandRouter } from '../commands/router.ts';
import type { Logger } from '../logger.ts';
import type { StateStore, StoreEvent } from '../state/store.ts';

/** The parts of a WebSocket the session uses (satisfied by `ws`). */
export interface SessionSocket {
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface SessionOptions {
  id: string;
  socket: SessionSocket;
  store: StateStore;
  router: CommandRouter;
  log: Logger;
  /** The person or panel on this connection, recorded with each command. */
  actor?: Actor;
  /** Site and room names for the welcome message. */
  room: () => { site: { id: string; name: string }; room: { id: string; name: string } };
  /** The version of the dashboards and automations, for the welcome message. */
  configVersion: string;
  /** Whether the service lock holds this connection; panels are told after `welcome`. */
  lockState?: (actor: Actor | undefined) => { locked: boolean; since?: number };
  /** Entities this connection may not change, with why; sent after `welcome` if any. */
  readOnly?: () => Record<EntityId, string>;
}

/** Skip telemetry when this much data is still waiting to go out on the socket. */
const TELEMETRY_BACKLOG_LIMIT = 64 * 1024;
const DEFAULT_TELEMETRY_HZ = 20;

type Selection = Set<string> | '*';

export class ClientSession {
  readonly id: string;
  readonly #socket: SessionSocket;
  readonly #store: StateStore;
  readonly #router: CommandRouter;
  readonly #log: Logger;
  readonly #actor: Actor | undefined;
  readonly #lockState: SessionOptions['lockState'];
  #lockSent: string | undefined;
  readonly #readOnly: SessionOptions['readOnly'];
  #readOnlySent = '{}';

  #entities: Selection = new Set();
  #telemetry: Selection = new Set();
  #telemetryIntervalMs = 1000 / DEFAULT_TELEMETRY_HZ;
  #telemetryBuffer = new Map<string, TelemetryFrame>();
  #telemetryTimer: NodeJS.Timeout | undefined;
  #unsubscribe: () => void;
  #closed = false;

  constructor(options: SessionOptions) {
    this.id = options.id;
    this.#socket = options.socket;
    this.#store = options.store;
    this.#router = options.router;
    this.#log = options.log;
    this.#actor = options.actor;
    this.#unsubscribe = this.#store.subscribe((event) => this.#onStoreEvent(event));

    this.#lockState = options.lockState;
    this.#readOnly = options.readOnly;

    const { site, room } = options.room();
    this.#send({
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      serverTime: Date.now(),
      site,
      room,
      configVersion: options.configVersion,
    });
    this.refreshLock();
    this.refreshReadOnly();
  }

  /** Tell the client which entities it may only look at, if that changed. */
  refreshReadOnly(): void {
    if (!this.#readOnly) return;
    const entities = this.#readOnly();
    const key = JSON.stringify(entities);
    if (key === this.#readOnlySent) return;
    this.#readOnlySent = key;
    this.#send({ type: 'read-only', entities });
  }

  /** Tell a panel whether the service lock holds it, if that changed. */
  refreshLock(): void {
    if (!this.#lockState || this.#actor?.kind !== 'panel') return;
    const state = this.#lockState(this.#actor);
    const key = JSON.stringify(state);
    if (key === this.#lockSent) return;
    this.#lockSent = key;
    this.#send({ type: 'lock', ...state });
  }

  close(): void {
    this.#closed = true;
    this.#unsubscribe();
    clearTimeout(this.#telemetryTimer);
  }

  async receive(raw: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.#send({ type: 'error', code: 'bad_message', message: 'Messages must be JSON' });
      return;
    }
    const result = ClientMessage.safeParse(parsed);
    if (!result.success) {
      this.#send({ type: 'error', code: 'bad_message', message: z.prettifyError(result.error) });
      return;
    }
    const message = result.data;

    switch (message.type) {
      case 'hello':
        if (message.protocol !== PROTOCOL_VERSION) {
          this.#send({
            type: 'error',
            code: 'unsupported_protocol',
            message: `This server speaks protocol ${PROTOCOL_VERSION}`,
          });
          this.#socket.close(4000, 'Unsupported protocol');
        }
        return;

      case 'subscribe':
        this.#entities = add(this.#entities, message.entities);
        this.#send({ type: 'snapshot', entities: this.#store.snapshot(message.entities) });
        return;

      case 'unsubscribe':
        this.#entities = remove(this.#entities, message.entities);
        return;

      case 'telemetry-subscribe':
        this.#telemetry = add(this.#telemetry, message.entities);
        if (message.maxRateHz !== undefined) this.#telemetryIntervalMs = 1000 / message.maxRateHz;
        return;

      case 'telemetry-unsubscribe':
        this.#telemetry = remove(this.#telemetry, message.entities);
        return;

      case 'command': {
        const result = await this.#router.execute(message.command, {
          kind: 'client',
          connectionId: this.id,
          ...(this.#actor ? { actor: this.#actor } : {}),
        });
        this.#send(
          result.ok
            ? { type: 'command-result', id: message.id, ok: true }
            : { type: 'command-result', id: message.id, ok: false, error: result.error },
        );
        return;
      }

      case 'browse': {
        const result = await this.#router.browse(
          { entityId: message.entityId, path: message.path, query: message.query },
          { kind: 'client', connectionId: this.id, ...(this.#actor ? { actor: this.#actor } : {}) },
        );
        this.#send(
          result.ok
            ? { type: 'browse-result', id: message.id, ok: true, result: result.result }
            : { type: 'browse-result', id: message.id, ok: false, error: result.error },
        );
        return;
      }

      case 'ping':
        this.#send({ type: 'pong', id: message.id, serverTime: Date.now() });
        return;
    }
  }

  #onStoreEvent(event: StoreEvent): void {
    switch (event.type) {
      case 'entities': {
        const upsert = event.upsert.filter((s: EntitySnapshot) =>
          has(this.#entities, s.definition.id),
        );
        const removed = event.remove.filter((id) => has(this.#entities, id));
        if (upsert.length > 0 || removed.length > 0) {
          this.#send({ type: 'entities', upsert, remove: removed });
        }
        return;
      }
      case 'state':
        if (has(this.#entities, event.entityId)) {
          this.#send({
            type: 'state',
            entityId: event.entityId,
            capability: event.capability,
            state: event.state,
          });
        }
        return;
      case 'availability': {
        const entities: Record<EntityId, Availability> = {};
        let any = false;
        for (const [id, availability] of Object.entries(event.changes)) {
          if (has(this.#entities, id)) {
            entities[id as EntityId] = availability;
            any = true;
          }
        }
        if (any) this.#send({ type: 'availability', entities });
        return;
      }
      case 'device-status':
        this.#send(
          event.message === undefined
            ? { type: 'device-status', deviceId: event.deviceId, status: event.status }
            : {
                type: 'device-status',
                deviceId: event.deviceId,
                status: event.status,
                message: event.message,
              },
        );
        return;
      case 'telemetry':
        if (!has(this.#telemetry, event.entityId)) return;
        this.#telemetryBuffer.set(`${event.entityId}#${event.capability}`, {
          entityId: event.entityId,
          capability: event.capability,
          values: event.values,
        });
        this.#telemetryTimer ??= setTimeout(
          () => this.#flushTelemetry(),
          this.#telemetryIntervalMs,
        );
        return;
    }
  }

  #flushTelemetry(): void {
    this.#telemetryTimer = undefined;
    const frames = [...this.#telemetryBuffer.values()];
    this.#telemetryBuffer.clear();
    if (frames.length === 0 || this.#closed) return;
    if (this.#socket.bufferedAmount > TELEMETRY_BACKLOG_LIMIT) return;
    this.#send({ type: 'telemetry', frames });
  }

  /** Send a message that isn't a reply, such as a notice that dashboards changed. */
  push(message: ServerMessage): void {
    this.#send(message);
  }

  #send(message: ServerMessage): void {
    if (this.#closed) return;
    try {
      this.#socket.send(JSON.stringify(message));
    } catch (error) {
      this.#log.warn(`Sending to client ${this.id} failed: ${String(error)}`);
    }
  }
}

function has(selection: Selection, id: string): boolean {
  return selection === '*' || selection.has(id);
}

function add(selection: Selection, entities: readonly string[] | '*'): Selection {
  if (selection === '*' || entities === '*') return '*';
  return new Set([...selection, ...entities]);
}

function remove(selection: Selection, entities: readonly string[] | '*'): Selection {
  if (entities === '*') return new Set();
  // Unsubscribing single ids from "everything" isn't supported; the client re-subscribes instead.
  if (selection === '*') return selection;
  const next = new Set(selection);
  for (const id of entities) next.delete(id);
  return next;
}
