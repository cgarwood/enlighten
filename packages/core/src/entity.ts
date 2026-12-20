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

/** An entity as the server and clients see it. */
export interface EntityDefinition extends LocalEntityDefinition {
  id: EntityId;
  deviceId: string;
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
