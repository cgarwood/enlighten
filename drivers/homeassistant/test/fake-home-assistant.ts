/**
 * A fake Home Assistant WebSocket API, built from the developer docs
 * (https://developers.home-assistant.io/docs/api/websocket). It answers the messages the
 * driver sends; it cannot prove the real server behaves the same, e.g. in message ordering.
 */
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import type { HassState } from '../src/entities.ts';

export interface ServiceCallRecord {
  domain: string;
  service: string;
  service_data?: Record<string, unknown>;
  target?: { entity_id?: string };
}

type Message = { id: number; type: string; [key: string]: unknown };

export class FakeHomeAssistant {
  token = 'good-token';
  states = new Map<string, HassState>();
  labels: { label_id: string; name: string }[] = [];
  registry: { entity_id: string; labels: string[] }[] = [];
  /** Refuse registry reads, as for a non-admin user. */
  registryUnauthorized = false;
  answerPings = true;
  calls: ServiceCallRecord[] = [];
  /** Decide a service call's outcome; return an error to fail it. Default: succeed. */
  onServiceCall: (call: ServiceCallRecord) => { code: string; message: string } | void = () => {};
  /** Called after each subscription is confirmed, before anything else is answered. */
  onSubscribe: (eventType: string) => void = () => {};

  readonly #server = new WebSocketServer({ port: 0, path: '/api/websocket' });
  readonly #sockets = new Set<WebSocket>();
  readonly #subscriptions: { socket: WebSocket; id: number; eventType: string }[] = [];
  #clock = Date.parse('2026-12-18T13:00:00Z');

  constructor() {
    this.#server.on('connection', (socket) => {
      this.#sockets.add(socket);
      socket.on('close', () => this.#sockets.delete(socket));
      let authed = false;
      socket.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.12.2' }));
      socket.on('message', (data) => {
        const message = JSON.parse(String(data)) as Message;
        if (!authed) {
          if (message.type === 'auth' && message.access_token === this.token) {
            authed = true;
            socket.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.12.2' }));
          } else {
            socket.send(JSON.stringify({ type: 'auth_invalid', message: 'Invalid access token' }));
            socket.close();
          }
          return;
        }
        this.#handle(socket, message);
      });
    });
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async ready(): Promise<void> {
    if (this.#server.address()) return;
    await new Promise<void>((resolve) => this.#server.once('listening', resolve));
  }

  get connectionCount(): number {
    return this.#sockets.size;
  }

  /** A fresh, later timestamp. */
  stamp(): string {
    this.#clock += 1_000;
    return new Date(this.#clock).toISOString();
  }

  /** Add or change an entity, and tell subscribers. Pass null to remove it. */
  setState(entityId: string, state: string | null, attributes: Record<string, unknown> = {}) {
    const next =
      state === null
        ? null
        : { entity_id: entityId, state, attributes, last_updated: this.stamp() };
    const old = this.states.get(entityId) ?? null;
    if (next) this.states.set(entityId, next);
    else this.states.delete(entityId);
    this.emit('state_changed', { entity_id: entityId, old_state: old, new_state: next });
    return next;
  }

  emit(eventType: string, data: unknown): void {
    for (const sub of this.#subscriptions) {
      if (sub.eventType !== eventType) continue;
      sub.socket.send(
        JSON.stringify({ id: sub.id, type: 'event', event: { event_type: eventType, data } }),
      );
    }
  }

  dropConnections(): void {
    for (const socket of this.#sockets) socket.terminate();
  }

  async close(): Promise<void> {
    this.dropConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #handle(socket: WebSocket, message: Message): void {
    const reply = (result: unknown) =>
      socket.send(JSON.stringify({ id: message.id, type: 'result', success: true, result }));
    const fail = (code: string, text: string) =>
      socket.send(
        JSON.stringify({
          id: message.id,
          type: 'result',
          success: false,
          error: { code, message: text },
        }),
      );

    switch (message.type) {
      case 'ping':
        if (this.answerPings) socket.send(JSON.stringify({ id: message.id, type: 'pong' }));
        return;
      case 'subscribe_events': {
        const eventType = String(message.event_type);
        this.#subscriptions.push({ socket, id: message.id, eventType });
        reply(null);
        this.onSubscribe(eventType);
        return;
      }
      case 'get_states':
        return reply([...this.states.values()]);
      case 'config/label_registry/list':
        if (this.registryUnauthorized) return fail('unauthorized', 'Unauthorized');
        return reply(this.labels);
      case 'config/entity_registry/list':
        if (this.registryUnauthorized) return fail('unauthorized', 'Unauthorized');
        return reply(this.registry);
      case 'call_service': {
        const call = {
          domain: String(message.domain),
          service: String(message.service),
          ...(message.service_data
            ? { service_data: message.service_data as Record<string, unknown> }
            : {}),
          target: message.target as { entity_id?: string },
        };
        this.calls.push(call);
        const error = this.onServiceCall(call);
        return error ? fail(error.code, error.message) : reply({ context: {} });
      }
      default:
        return fail('unknown_command', `Unknown command ${message.type}`);
    }
  }
}
