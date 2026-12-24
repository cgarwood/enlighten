import { z } from 'zod';
import {
  AssetPath,
  HexColor,
  isCapabilityType,
  validateCapabilityMeta,
  type CapabilityMeta,
  type CapabilityState,
  type CapabilityType,
  type StatefulCapabilityType,
  type ValidationResult,
} from './capabilities.ts';
import { SEGMENT_PATTERN, type EntityId } from './ids.ts';

/** Whether an entity can be controlled right now. Offline entities keep their last state. */
export interface Availability {
  online: boolean;
  reason?: string;
}

/** The capabilities an entity has, each with its static metadata. */
export type EntityCapabilities = { [C in CapabilityType]?: CapabilityMeta<C> };

/** An entity as a driver defines it: `key` is unique within the device. */
export interface LocalEntityDefinition {
  key: string;
  name: string;
  capabilities: EntityCapabilities;
  /** The colour the device gives it (a macro's colour), `#rrggbb`; panels use it as its accent. */
  color?: string;
  /** Its picture on the device (a macro's icon), an asset path; panels show it as its icon. */
  image?: string;
}

/** A room or zone an admin groups entities into ("Stage", "Booth"), in the order they set. */
export interface Zone {
  id: string;
  name: string;
}

/**
 * An entity as the server and clients see it. `name` is the name to show: the friendly name an
 * admin gave it (Admin › Entities), else the driver's.
 */
export interface EntityDefinition extends LocalEntityDefinition {
  id: EntityId;
  deviceId: string;
  /** The driver's own name for it; present only when a friendly name replaces `name`. */
  driverName?: string;
  /** The room or zone an admin put it in. */
  zone?: Zone;
}

/** What an admin set for one entity: a friendly name, a zone, or both. */
export interface EntityLabel {
  name?: string;
  zone?: Zone;
}

/** One row of Admin › Entities: an entity the server knows now, or one with a stored label. */
export interface EntityListing {
  id: EntityId;
  deviceId: string;
  deviceLabel: string;
  key: string;
  /** The driver's name; absent if the device hasn't reported the entity since the server started. */
  driverName?: string;
  /** The friendly name, if one is set. */
  name?: string;
  /** The zone's id, if it has one. */
  zone?: string;
  capabilities: string[];
  /** Whether its device reports it now. Labels stay while a device is offline. */
  reported: boolean;
}

/** Apply an admin's label to a definition as the driver gave it. */
export function labelDefinition(
  definition: EntityDefinition,
  label: EntityLabel | undefined,
): EntityDefinition {
  if (!label?.name && !label?.zone) return definition;
  return {
    ...definition,
    ...(label.name ? { name: label.name, driverName: definition.name } : {}),
    ...(label.zone ? { zone: { id: label.zone.id, name: label.zone.name } } : {}),
  };
}

/** The live state of each stateful capability. A capability is absent until first reported. */
export type EntityState = { [C in StatefulCapabilityType]?: CapabilityState<C> };

export interface EntitySnapshot {
  definition: EntityDefinition;
  state: EntityState;
  availability: Availability;
}

const LocalEntityDefinitionShape = z.strictObject({
  key: z.string().regex(SEGMENT_PATTERN, 'must be a lowercase id segment'),
  name: z.string().min(1),
  capabilities: z.record(z.string(), z.unknown()),
  color: HexColor.optional(),
  image: AssetPath.optional(),
});

/** Validate an entity definition coming from a driver, including each capability's metadata. */
export function validateLocalEntityDefinition(
  input: unknown,
): ValidationResult<LocalEntityDefinition> {
  const shape = LocalEntityDefinitionShape.safeParse(input);
  if (!shape.success) return { ok: false, error: z.prettifyError(shape.error) };

  const capabilities: Record<string, unknown> = {};
  for (const [type, meta] of Object.entries(shape.data.capabilities)) {
    if (!isCapabilityType(type)) {
      return { ok: false, error: `Entity "${shape.data.key}": unknown capability "${type}"` };
    }
    const result = validateCapabilityMeta(type, meta);
    if (!result.ok) {
      return { ok: false, error: `Entity "${shape.data.key}", ${type}: ${result.error}` };
    }
    capabilities[type] = result.value;
  }
  if (Object.keys(capabilities).length === 0) {
    return { ok: false, error: `Entity "${shape.data.key}" has no capabilities` };
  }
  return {
    ok: true,
    value: {
      key: shape.data.key,
      name: shape.data.name,
      capabilities,
      ...(shape.data.color ? { color: shape.data.color.toLowerCase() } : {}),
      ...(shape.data.image ? { image: shape.data.image } : {}),
    },
  };
}
