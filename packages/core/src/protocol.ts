/**
 * The WebSocket protocol between clients (panels, admin pages) and the server.
 * See docs/protocol.md.
 *
 * Every message is a JSON object with a `type`. Client messages are validated with Zod on
 * arrival; server messages are typed but trusted.
 */
import { z } from 'zod';
import type { PanelLockState } from './auth.ts';
import type { BrowseResult } from './browse.ts';
import type { CapabilityType, TelemetryCapabilityType } from './capabilities.ts';
import type { CommandError } from './commands.ts';
import type { DeviceHealth, DeviceStatus } from './driver.ts';
import type { Availability, EntitySnapshot } from './entity.ts';
import type { EntityId } from './ids.ts';

export const PROTOCOL_VERSION = 1;
export const WEBSOCKET_PATH = '/ws';

// --- client → server ------------------------------------------------------------------------

const EntitySelection = z.union([z.literal('*'), z.array(z.string()).max(10_000)]);

export const ClientMessage = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('hello'),
    protocol: z.number().int(),
    client: z.strictObject({ name: z.string().max(200).optional() }).optional(),
  }),
  /** Receive a snapshot of these entities, then every change to them. */
  z.strictObject({ type: z.literal('subscribe'), entities: EntitySelection }),
  z.strictObject({ type: z.literal('unsubscribe'), entities: EntitySelection }),
  /** Receive telemetry frames (e.g. meters) for these entities, at most `maxRateHz` a second. */
  z.strictObject({
    type: z.literal('telemetry-subscribe'),
    entities: EntitySelection,
    maxRateHz: z.number().min(1).max(60).optional(),
  }),
  z.strictObject({ type: z.literal('telemetry-unsubscribe'), entities: EntitySelection }),
  /** Ask the server to run a command. `id` is chosen by the client and echoed in the result. */
  z.strictObject({
    type: z.literal('command'),
    id: z.string().min(1).max(64),
    command: z.strictObject({
      entityId: z.string(),
      capability: z.string(),
      action: z.string(),
      params: z.unknown().optional(),
    }),
  }),
  /**
   * Read one level of a `browse` entity's tree; `path` null (or absent) for the top level.
   * `query` searches a level that offers `search`. Answered with `browse-result` carrying the
   * same `id`.
   */
  z.strictObject({
    type: z.literal('browse'),
    id: z.string().min(1).max(64),
    entityId: z.string(),
    path: z.string().max(1_000).nullable().optional(),
    query: z.string().max(200).optional(),
  }),
  /** Measure round-trip time and the server's clock, for clock display. */
  z.strictObject({ type: z.literal('ping'), id: z.string().min(1).max(64) }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

// --- server → client ------------------------------------------------------------------------

export interface NamedId {
  id: string;
  name: string;
}

export interface TelemetryFrame {
  entityId: EntityId;
  capability: TelemetryCapabilityType;
  values: number[];
}

export type ServerMessage =
  | {
      type: 'welcome';
      protocol: number;
      /** Server time (epoch ms) when sent, for clock display. Refine with `ping`. */
      serverTime: number;
      site: NamedId;
      room: NamedId;
      /**
       * Changes whenever dashboards or automations do. A client that reconnects to a different
       * version missed a `dashboards-changed`.
       */
      configVersion: string;
    }
  /** The current state of the entities just subscribed to. */
  | { type: 'snapshot'; entities: EntitySnapshot[] }
  /** Entities that were added, redefined or removed while subscribed. */
  | { type: 'entities'; upsert: EntitySnapshot[]; remove: EntityId[] }
  /** The confirmed new state of one capability (the whole capability state). */
  | { type: 'state'; entityId: EntityId; capability: CapabilityType; state: unknown }
  | { type: 'availability'; entities: Record<EntityId, Availability> }
  /** One batch of telemetry. Frames may be dropped under load; only the latest matters. */
  | { type: 'telemetry'; frames: TelemetryFrame[] }
  /** Sent to every client when a device's status changes, or what that means. */
  | ({
      type: 'device-status';
      deviceId: string;
      status: DeviceStatus;
      message?: string;
    } & DeviceHealth)
  | { type: 'command-result'; id: string; ok: true }
  | { type: 'command-result'; id: string; ok: false; error: CommandError }
  | { type: 'browse-result'; id: string; ok: true; result: BrowseResult }
  | { type: 'browse-result'; id: string; ok: false; error: CommandError }
  | { type: 'pong'; id: string; serverTime: number }
  /** Config in the config folder (dashboards, automations) changed: refetch what is shown. */
  | { type: 'dashboards-changed'; configVersion: string }
  /**
   * An admin changed friendly names or rooms. Subscribed entities arrive again as `entities`
   * upserts; this tells pages that list stored labels (Admin › Entities, editors) to refetch.
   */
  | { type: 'entity-labels-changed' }
  /**
   * Whether this panel is locked: sent to panels after `welcome` and whenever it changes. A
   * locked panel's commands are refused, except its emergency buttons'.
   */
  | ({ type: 'lock' } & PanelLockState)
  /** Some panel locked or opened: pages that show panels' locks refetch. */
  | { type: 'panel-locks-changed' }
  /**
   * Entities this connection may see but not change, with why ("Admins only"): variables whose
   * change rule leaves it out. Sent after `welcome` when there are any, and whenever the list
   * changes. Commands to them are refused.
   */
  | { type: 'read-only'; entities: Record<EntityId, string> }
  /** An admin changed the site or room name, or first-run setup set them (and their ids). */
  | { type: 'names-changed'; site: NamedId; room: NamedId }
  /** An admin changed the variables' definitions: pages that list them refetch. */
  | { type: 'variables-changed' }
  /** Devices were found on the network, or went: Admin › Devices refetches. */
  | { type: 'discovery-changed' }
  | { type: 'error'; code: 'bad_message' | 'unsupported_protocol'; message: string };

export type ServerMessageType = ServerMessage['type'];
