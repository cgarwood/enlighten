import {
  validateCapabilityEvent,
  validateCapabilityState,
  validateLocalEntityDefinition,
  validateSavedConfig,
  type Availability,
  type ConfigWithSecrets,
  type DriverContext,
  type LocalEntityDefinition,
  type ValidationResult,
} from '@enlighten/core';

export interface DriverRecord {
  /** The entities last declared, and how often they were. */
  entities: LocalEntityDefinition[];
  entityCalls: number;
  /** The latest state, by `entity/capability`. */
  state: Map<string, unknown>;
  /** Every state reported, in order. */
  updates: { key: string; capability: string; state: unknown }[];
  availability: Map<string, Availability>;
  events: unknown[];
  /** `status`, or `status: message`. */
  statuses: string[];
  /** `level: message`. */
  logs: string[];
  /** Settings given to `saveConfig`, one entry a call. */
  saved: ConfigWithSecrets[];
  /** Reasons given to `connectionLost`. */
  lost: string[];
}

/**
 * A driver context that records what a driver reports, by the server's rules, so that a test
 * can't pass on something a panel would never see. Invalid entities, states and events throw.
 * State for an entity that isn't declared (yet) is ignored, which is normal while connecting.
 */
export function recordingContext(deviceId = 'device'): {
  ctx: DriverContext;
  record: DriverRecord;
} {
  const record: DriverRecord = {
    entities: [],
    entityCalls: 0,
    state: new Map(),
    updates: [],
    availability: new Map(),
    events: [],
    statuses: [],
    logs: [],
    saved: [],
    lost: [],
  };

  const mustBeValid = (what: string, result: ValidationResult<unknown>) => {
    if (!result.ok) throw new Error(`The server would drop ${what}: ${result.error}`);
  };
  /** Whether the entity is declared; throws if it is, but without this capability. */
  const isDeclared = (key: string, capability: string): boolean => {
    const entity = record.entities.find((e) => e.key === key);
    if (entity && !Object.hasOwn(entity.capabilities, capability)) {
      throw new Error(`The server would drop ${key}/${capability}: ${key} has no ${capability}`);
    }
    return entity !== undefined;
  };

  const ctx: DriverContext = {
    deviceId,
    log: (level, message) => record.logs.push(`${level}: ${message}`),
    updateStatus: (status, message) =>
      record.statuses.push(message ? `${status}: ${message}` : status),
    saveConfig: (config, secrets = {}) => {
      mustBeValid('saved settings', validateSavedConfig({ config, secrets }));
      record.saved.push({ config, secrets });
    },
    setEntities: (entities) => {
      const keys = new Set<string>();
      for (const entity of entities) {
        mustBeValid(`entity "${entity.key}"`, validateLocalEntityDefinition(entity));
        if (keys.has(entity.key)) throw new Error(`Entity "${entity.key}" is declared twice`);
        keys.add(entity.key);
      }
      record.entities = entities;
      record.entityCalls++;
    },
    updateState: (key, capability, state) => {
      if (!isDeclared(key, capability)) return;
      mustBeValid(`the state of ${key}/${capability}`, validateCapabilityState(capability, state));
      record.state.set(`${key}/${capability}`, state);
      record.updates.push({ key, capability, state });
    },
    setEntityAvailability: (key, availability) => record.availability.set(key, availability),
    publishTelemetry: () => {},
    emitEvent: (key, capability, event) => {
      if (!isDeclared(key, capability)) return;
      mustBeValid(`an event of ${key}/${capability}`, validateCapabilityEvent(capability, event));
      record.events.push(event);
    },
    connectionLost: (reason) => record.lost.push(reason),
  };
  return { ctx, record };
}
