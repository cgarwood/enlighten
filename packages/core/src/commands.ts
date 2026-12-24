import type { Actor } from './auth.ts';
import type {
  CapabilityActionName,
  CapabilityActionParams,
  CapabilityType,
} from './capabilities.ts';
import type { EntityId } from './ids.ts';

type CommandUnion<Target> = {
  [C in CapabilityType]: {
    [A in CapabilityActionName<C>]: Target & {
      capability: C;
      action: A;
      params: CapabilityActionParams<C, A>;
    };
  }[CapabilityActionName<C>];
}[CapabilityType];

/** A command as a client sends it: addressed by full entity id. */
export type Command = CommandUnion<{ entityId: EntityId }>;

/** A command as a driver receives it: addressed by the entity's key within the device. */
export type LocalCommand = CommandUnion<{ entity: string }>;

export const CommandErrorCodes = [
  /** No such entity. */
  'unknown_entity',
  /** The entity lacks the capability, or the capability lacks the action. */
  'unsupported',
  /** The parameters failed validation. */
  'invalid_params',
  /** The entity's device is offline or disabled. */
  'unavailable',
  /** The device rejected the command or the driver failed. */
  'device_error',
  /** The driver did not answer in time. */
  'timeout',
  /** A browse path or asset that does not exist (any more). */
  'not_found',
  /** The room is in service lock and this panel may not change this entity. */
  'locked',
  /** The command was valid but can't be done now, e.g. a routine that is already running. */
  'busy',
  /** This panel or person may not change this entity (a variable's change rule). */
  'not_allowed',
] as const;
export type CommandErrorCode = (typeof CommandErrorCodes)[number];

export interface CommandError {
  code: CommandErrorCode;
  message: string;
}

export type CommandResult = { ok: true } | { ok: false; error: CommandError };

/** Who sent a command. Kept with each command for the audit trail. */
export type CommandOrigin =
  | { kind: 'client'; connectionId: string; actor?: Actor }
  | { kind: 'automation'; automationId: string }
  | { kind: 'system' };
