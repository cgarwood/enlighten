/**
 * The live state store: the one place every driver reports into and every client reads from.
 *
 * It validates everything drivers send (a driver runs in its own process and is not trusted
 * to send well-formed data), keeps the latest confirmed state of every entity, derives each
 * entity's availability from its device's status, and emits an event only for real changes.
 * Telemetry passes straight through without being stored.
 */
import { isDeepStrictEqual } from 'node:util';
import {
  isCapabilityType,
  isEventCapability,
  parseEntityId,
  validateCapabilityEvent,
  isStatefulCapability,
  isTelemetryCapability,
  labelDefinition,
  makeEntityId,
  validateCapabilityState,
  validateLocalEntityDefinition,
  validateMeterFrame,
  type Availability,
  type CapabilityType,
  type DeviceHealth,
  type DeviceStatus,
  type EntityDefinition,
  type EntityId,
  type EntityLabel,
  type EntitySnapshot,
  type EntityState,
  type EventCapabilityType,
  type EventFilter,
  type EventSubscription,
  type TelemetryCapabilityType,
} from '@enlighten/core';
import { silentLogger, type Logger } from '../logger.ts';

export type StoreEvent =
  | { type: 'entities'; upsert: EntitySnapshot[]; remove: EntityId[] }
  | { type: 'state'; entityId: EntityId; capability: CapabilityType; state: unknown }
  | { type: 'availability'; changes: Record<EntityId, Availability> }
  | ({
      type: 'device-status';
      deviceId: string;
      status: DeviceStatus;
      message?: string;
    } & DeviceHealth)
  | {
      type: 'telemetry';
      entityId: EntityId;
      capability: TelemetryCapabilityType;
      values: number[];
    }
  /** An incoming message (MIDI, DMX, RossTalk); passed to listeners, never stored. */
  | {
      type: 'event';
      entityId: EntityId;
      capability: EventCapabilityType;
      event: Record<string, unknown>;
    }
  /** What a device's entities are watched for changed; see `subscriptions`. */
  | { type: 'subscriptions'; deviceId: string };

export type StoreListener = (event: StoreEvent) => void;

interface EntityRecord {
  /** As the driver gave it. */
  base: EntityDefinition;
  /** As clients see it: with the admin's friendly name, room and zone. */
  definition: EntityDefinition;
  state: EntityState;
  /** Set by the driver to take one entity offline while the device is connected. */
  override: Availability | undefined;
  availability: Availability;
}

interface Watch {
  key: string;
  capability: EventCapabilityType;
  filter: EventFilter;
}

interface DeviceRecord {
  status: DeviceStatus;
  message: string | undefined;
  /** The last failure since it was connected, so that trying again doesn't look like recovery. */
  failure: DeviceStatus | undefined;
  health: DeviceHealth;
  entityIds: Set<EntityId>;
}

export interface Namespace {
  site: string;
  room: string;
}

const STATUS_REASONS: Record<DeviceStatus, string> = {
  ok: 'Connected',
  connecting: 'Connecting',
  disconnected: 'Disconnected',
  connection_failure: 'Cannot connect',
  bad_config: 'Configuration error',
  unknown_error: 'Error',
  unknown_warning: 'Warning',
  authentication_failure: 'Login failed',
  insufficient_permissions: 'Permission denied',
  disabled: 'Disabled',
};

export class StateStore {
  #namespace: Namespace;
  readonly #log: Logger;
  readonly #entities = new Map<EntityId, EntityRecord>();
  readonly #devices = new Map<string, DeviceRecord>();
  readonly #listeners = new Set<StoreListener>();
  /** Event watches by device, then by a token per `watch` call. */
  readonly #watches = new Map<string, Map<symbol, Watch>>();
  readonly #watchesChanged = new Set<string>();
  /** Friendly names, rooms and zones, by device id and entity key. */
  #labels: (deviceId: string, key: string) => EntityLabel | undefined = () => undefined;
  #judge: (deviceId: string, status: DeviceStatus) => DeviceHealth = (_id, status) => ({
    condition: plainCondition(status),
  });

  constructor(namespace: Namespace, log: Logger = silentLogger) {
    this.#namespace = namespace;
    this.#log = log;
  }

  get namespace(): Namespace {
    return this.#namespace;
  }

  /**
   * Change the site and room in every entity id. Anything that stored an id then points nowhere,
   * so this is only for first-run setup, before there are devices.
   */
  setNamespace(namespace: Namespace): void {
    if (isDeepStrictEqual(namespace, this.#namespace)) return;
    this.#namespace = namespace;
    const remove = [...this.#entities.keys()];
    const records = [...this.#entities.values()];
    this.#entities.clear();
    for (const device of this.#devices.values()) device.entityIds = new Set();
    for (const record of records) {
      const { deviceId, key } = record.base;
      const id = this.entityId(deviceId, key);
      record.base = { ...record.base, id };
      record.definition = this.#labelled(record.base);
      this.#entities.set(id, record);
      this.#device(deviceId).entityIds.add(id);
    }
    if (records.length > 0)
      this.#emit({ type: 'entities', upsert: records.map(snapshotOf), remove });
  }

  /** Listen to every change. Returns a function that stops listening. */
  subscribe(listener: StoreListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  entityId(deviceId: string, key: string): EntityId {
    return makeEntityId({ ...this.#namespace, device: deviceId, entity: key });
  }

  get(entityId: string): EntitySnapshot | undefined {
    const record = this.#entities.get(entityId as EntityId);
    return record && snapshotOf(record);
  }

  /**
   * Replace how entities are labelled: friendly names, rooms and zones, by device id and entity
   * key (a map by `deviceId/key`, or a function). Entities whose name, room or zone changes are
   * sent again as `entities` upserts.
   */
  setLabels(
    labels:
      | ReadonlyMap<string, EntityLabel>
      | ((deviceId: string, key: string) => EntityLabel | undefined),
  ): void {
    this.#labels =
      typeof labels === 'function' ? labels : (deviceId, key) => labels.get(`${deviceId}/${key}`);
    const upsert: EntitySnapshot[] = [];
    for (const record of this.#entities.values()) {
      const definition = this.#labelled(record.base);
      if (isDeepStrictEqual(definition, record.definition)) continue;
      record.definition = definition;
      upsert.push(snapshotOf(record));
    }
    if (upsert.length > 0) this.#emit({ type: 'entities', upsert, remove: [] });
  }

  #labelled(base: EntityDefinition): EntityDefinition {
    return labelDefinition(base, this.#labels(base.deviceId, base.key));
  }

  /** Snapshots of the selected entities that exist; unknown ids are skipped. */
  snapshot(selection: readonly string[] | '*'): EntitySnapshot[] {
    if (selection === '*') return [...this.#entities.values()].map(snapshotOf);
    const result: EntitySnapshot[] = [];
    for (const id of selection) {
      const record = this.#entities.get(id as EntityId);
      if (record) result.push(snapshotOf(record));
    }
    return result;
  }

  deviceStatus(deviceId: string): { status: DeviceStatus; message?: string } | undefined {
    const device = this.#devices.get(deviceId);
    if (!device) return undefined;
    return device.message === undefined
      ? { status: device.status }
      : { status: device.status, message: device.message };
  }

  /** What the device's status means: whether it is off, starting or has a problem. */
  deviceHealth(deviceId: string): DeviceHealth | undefined {
    return this.#devices.get(deviceId)?.health;
  }

  /** Replace how a status is judged (see PowerMonitor). */
  setJudge(judge: (deviceId: string, status: DeviceStatus) => DeviceHealth): void {
    this.#judge = judge;
  }

  /** Judge a device again: what powers it changed, or it has had long enough to start. */
  refreshDevice(deviceId: string): void {
    const device = this.#devices.get(deviceId);
    if (device) this.setDeviceStatus(deviceId, device.status, device.message);
  }

  setDeviceStatus(deviceId: string, status: DeviceStatus, message?: string): void {
    const device = this.#device(deviceId);
    if (isConnectedStatus(status) || status === 'disabled') device.failure = undefined;
    else if (status !== 'connecting') device.failure = status;
    const health = this.#judge(
      deviceId,
      status === 'connecting' ? (device.failure ?? status) : status,
    );
    if (
      device.status === status &&
      device.message === message &&
      isDeepStrictEqual(device.health, health)
    ) {
      return;
    }
    device.status = status;
    device.message = message;
    device.health = health;
    this.#emit({
      type: 'device-status',
      deviceId,
      status,
      ...(message === undefined ? {} : { message }),
      ...health,
    });
    this.#refreshAvailability(device.entityIds);
  }

  /**
   * Replace a device's entities. Entities that keep their key keep the state of capabilities
   * they still have. Invalid definitions are logged and skipped.
   */
  setDeviceEntities(deviceId: string, definitions: unknown[]): void {
    const device = this.#device(deviceId);
    const next = new Map<EntityId, EntityDefinition>();
    for (const input of definitions) {
      const result = validateLocalEntityDefinition(input);
      if (!result.ok) {
        this.#log.warn(`Device ${deviceId} sent an invalid entity: ${result.error}`);
        continue;
      }
      const id = this.entityId(deviceId, result.value.key);
      if (next.has(id)) {
        this.#log.warn(`Device ${deviceId} sent entity "${result.value.key}" twice`);
        continue;
      }
      next.set(id, { ...result.value, id, deviceId });
    }

    const upsert: EntitySnapshot[] = [];
    const remove: EntityId[] = [];

    for (const id of device.entityIds) {
      if (!next.has(id)) {
        this.#entities.delete(id);
        remove.push(id);
      }
    }
    for (const [id, base] of next) {
      const existing = this.#entities.get(id);
      const definition = this.#labelled(base);
      if (existing && isDeepStrictEqual(existing.definition, definition)) continue;

      const state: EntityState = {};
      if (existing) {
        for (const [capability, value] of Object.entries(existing.state)) {
          if (Object.hasOwn(definition.capabilities, capability)) {
            (state as Record<string, unknown>)[capability] = value;
          }
        }
      }
      const override = existing?.override;
      const record: EntityRecord = {
        base,
        definition,
        state,
        override,
        availability: availabilityFor(device, override),
      };
      this.#entities.set(id, record);
      upsert.push(snapshotOf(record));
    }

    device.entityIds = new Set(next.keys());
    if (upsert.length > 0 || remove.length > 0) this.#emit({ type: 'entities', upsert, remove });
  }

  /** Forget a device and all its entities. */
  removeDevice(deviceId: string): void {
    const device = this.#devices.get(deviceId);
    if (!device) return;
    for (const id of device.entityIds) this.#entities.delete(id);
    this.#devices.delete(deviceId);
    if (device.entityIds.size > 0) {
      this.#emit({ type: 'entities', upsert: [], remove: [...device.entityIds] });
    }
  }

  /** Record a capability's confirmed state. Returns false if it was rejected. */
  updateState(deviceId: string, key: string, capability: string, state: unknown): boolean {
    const record = this.#record(deviceId, key, capability, 'state');
    if (!record || !isCapabilityType(capability) || !isStatefulCapability(capability)) return false;

    const result = validateCapabilityState(capability, state);
    if (!result.ok) {
      this.#log.warn(
        `Device ${deviceId} sent invalid ${capability} state for "${key}": ${result.error}`,
      );
      return false;
    }
    const states = record.state as Record<string, unknown>;
    if (isDeepStrictEqual(states[capability], result.value)) return true;
    states[capability] = result.value;
    this.#emit({ type: 'state', entityId: record.definition.id, capability, state: result.value });
    return true;
  }

  /** Take one entity offline (or back online) while its device stays connected. */
  setEntityAvailability(deviceId: string, key: string, availability: Availability): void {
    const record = this.#entities.get(this.entityId(deviceId, key));
    const device = this.#devices.get(deviceId);
    if (!record || !device) return;
    record.override = availability.online ? undefined : availability;
    this.#refreshAvailability([record.definition.id]);
  }

  /** Pass a telemetry frame to listeners without storing it. */
  publishTelemetry(deviceId: string, key: string, capability: string, values: unknown): void {
    const record = this.#record(deviceId, key, capability, 'telemetry');
    if (!record || !isCapabilityType(capability) || !isTelemetryCapability(capability)) return;
    const frame = validateMeterFrame(values);
    if (!frame.ok) return;
    this.#emit({
      type: 'telemetry',
      entityId: record.definition.id,
      capability,
      values: frame.value,
    });
  }

  /** Pass an incoming event to listeners without storing it. */
  publishEvent(deviceId: string, key: string, capability: string, event: unknown): void {
    const record = this.#record(deviceId, key, capability, 'event');
    if (!record || !isEventCapability(capability)) return;
    const result = validateCapabilityEvent(capability, event);
    if (!result.ok) {
      this.#log.warn(`Device ${deviceId} sent an invalid ${capability} event: ${result.error}`);
      return;
    }
    this.#emit({
      type: 'event',
      entityId: record.definition.id,
      capability,
      event: result.value as Record<string, unknown>,
    });
  }

  /**
   * Watch an entity's events with a filter: its device then passes on the events that match.
   * The entity need not exist yet. Returns a function that stops watching.
   */
  watch(entityId: EntityId, capability: EventCapabilityType, filter: EventFilter): () => void {
    const parts = parseEntityId(entityId);
    if (!parts) return () => {};
    const token = Symbol(entityId);
    let watches = this.#watches.get(parts.device);
    if (!watches) {
      watches = new Map();
      this.#watches.set(parts.device, watches);
    }
    watches.set(token, { key: parts.entity, capability, filter });
    this.#watchChanged(parts.device);
    return () => {
      if (watches.delete(token)) this.#watchChanged(parts.device);
    };
  }

  /** What a device's entities are watched for, one entry per entity and capability. */
  subscriptions(deviceId: string): EventSubscription[] {
    const grouped = new Map<string, EventSubscription>();
    for (const watch of this.#watches.get(deviceId)?.values() ?? []) {
      const id = `${watch.key}#${watch.capability}`;
      let entry = grouped.get(id);
      if (!entry) {
        entry = { key: watch.key, capability: watch.capability, filters: [] };
        grouped.set(id, entry);
      }
      if (!entry.filters.some((f) => isDeepStrictEqual(f, watch.filter))) {
        entry.filters.push(watch.filter);
      }
    }
    return [...grouped.values()];
  }

  /** Announce changed watches once the current burst (e.g. loading automations) is done. */
  #watchChanged(deviceId: string): void {
    if (this.#watchesChanged.size === 0) {
      queueMicrotask(() => {
        const devices = [...this.#watchesChanged];
        this.#watchesChanged.clear();
        for (const device of devices) this.#emit({ type: 'subscriptions', deviceId: device });
      });
    }
    this.#watchesChanged.add(deviceId);
  }

  #device(deviceId: string): DeviceRecord {
    let device = this.#devices.get(deviceId);
    if (!device) {
      device = {
        status: 'connecting',
        message: undefined,
        failure: undefined,
        health: { condition: 'connecting' },
        entityIds: new Set(),
      };
      this.#devices.set(deviceId, device);
    }
    return device;
  }

  #record(
    deviceId: string,
    key: string,
    capability: string,
    purpose: 'state' | 'telemetry' | 'event',
  ): EntityRecord | undefined {
    let id: EntityId;
    try {
      id = this.entityId(deviceId, key);
    } catch {
      return undefined;
    }
    const record = this.#entities.get(id);
    if (!record) {
      this.#log.debug(`Device ${deviceId} sent ${purpose} for unknown entity "${key}"`);
      return undefined;
    }
    if (!Object.hasOwn(record.definition.capabilities, capability)) {
      this.#log.warn(
        `Device ${deviceId} sent ${capability} ${purpose} for "${key}", which lacks it`,
      );
      return undefined;
    }
    return record;
  }

  #refreshAvailability(ids: Iterable<EntityId>): void {
    const changes: Record<EntityId, Availability> = {};
    let changed = false;
    for (const id of ids) {
      const record = this.#entities.get(id);
      const device = record && this.#devices.get(record.definition.deviceId);
      if (!record || !device) continue;
      const availability = availabilityFor(device, record.override);
      if (isDeepStrictEqual(availability, record.availability)) continue;
      record.availability = availability;
      changes[id] = availability;
      changed = true;
    }
    if (changed) this.#emit({ type: 'availability', changes });
  }

  #emit(event: StoreEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        this.#log.error(`State listener failed: ${String(error)}`);
      }
    }
  }
}

/**
 * Whether a device with this status is connected and can be used. A warning is something for an
 * admin to look into ("firmware is out of date"), not a lost connection.
 */
export function isConnectedStatus(status: DeviceStatus | undefined): boolean {
  return status === 'ok' || status === 'unknown_warning';
}

function plainCondition(status: DeviceStatus): DeviceHealth['condition'] {
  if (isConnectedStatus(status)) return 'online';
  return status === 'connecting' || status === 'disabled' ? status : 'problem';
}

function availabilityFor(device: DeviceRecord, override: Availability | undefined): Availability {
  if (!isConnectedStatus(device.status)) {
    return {
      online: false,
      reason: device.health.conditionReason ?? device.message ?? STATUS_REASONS[device.status],
    };
  }
  return override ?? { online: true };
}

function snapshotOf(record: EntityRecord): EntitySnapshot {
  return {
    definition: record.definition,
    state: structuredClone(record.state),
    availability: record.availability,
  };
}
