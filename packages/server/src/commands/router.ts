/**
 * Routes client commands to the right device: client → server → driver.
 *
 * Checks happen here, in the server, so a driver only ever receives well-formed commands for
 * entities and actions it declared. The router reports whether the device accepted the
 * command; the confirmed result always arrives separately as a state update.
 */
import {
  CAPABILITIES,
  isCapabilityType,
  parseEntityId,
  validateActionParams,
  type CommandOrigin,
  type CommandResult,
  type CommandErrorCode,
  type LocalCommand,
} from '@enlighten/core';
import { silentLogger, type Logger } from '../logger.ts';
import type { StateStore } from '../state/store.ts';

/** Anything that can carry a command to a device; in practice, a driver process. */
export interface CommandTarget {
  sendCommand(command: LocalCommand): Promise<CommandResult>;
}

export interface RawCommand {
  entityId: string;
  capability: string;
  action: string;
  params?: unknown;
}

export interface CommandRouterOptions {
  store: StateStore;
  targetFor: (deviceId: string) => CommandTarget | undefined;
  timeoutMs?: number;
  log?: Logger;
}

/**
 * Actions where only the latest value matters. While one is in flight to a device, newer ones
 * for the same entity replace each other in a one-slot queue, so dragging a fader never
 * builds a backlog on a slow device.
 */
const COALESCED_ACTIONS = new Set(['level.set']);

interface Lane {
  busy: boolean;
  queued: { command: LocalCommand; waiters: ((result: CommandResult) => void)[] } | undefined;
}

export const DEFAULT_COMMAND_TIMEOUT_MS = 5_000;

type CommandFailure = Extract<CommandResult, { ok: false }>;

const fail = (code: CommandErrorCode, message: string): CommandFailure => ({
  ok: false,
  error: { code, message },
});

export class CommandRouter {
  readonly #store: StateStore;
  readonly #targetFor: (deviceId: string) => CommandTarget | undefined;
  readonly #timeoutMs: number;
  readonly #log: Logger;
  readonly #lanes = new Map<string, Lane>();

  constructor(options: CommandRouterOptions) {
    this.#store = options.store;
    this.#targetFor = options.targetFor;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.#log = options.log ?? silentLogger;
  }

  async execute(raw: RawCommand, origin: CommandOrigin): Promise<CommandResult> {
    const prepared = this.#prepare(raw);
    if ('error' in prepared) {
      this.#log.debug(
        `Rejected ${describe(raw)} from ${originLabel(origin)}: ${prepared.error.error.message}`,
      );
      return prepared.error;
    }
    const { deviceId, command } = prepared;
    this.#log.debug(`${describe(raw)} from ${originLabel(origin)}`);

    const target = this.#targetFor(deviceId);
    if (!target) return fail('unavailable', 'The device is not running');

    const coalesce = COALESCED_ACTIONS.has(`${command.capability}.${command.action}`);
    if (!coalesce) return this.#send(target, command);
    return this.#sendCoalesced(target, `${raw.entityId}#${command.capability}`, command);
  }

  #prepare(
    raw: RawCommand,
  ): { deviceId: string; command: LocalCommand } | { error: CommandFailure } {
    const parts = parseEntityId(raw.entityId);
    const snapshot = parts && this.#store.get(raw.entityId);
    if (!parts || !snapshot) {
      return { error: fail('unknown_entity', `No entity "${raw.entityId}"`) };
    }
    if (
      !isCapabilityType(raw.capability) ||
      !Object.hasOwn(snapshot.definition.capabilities, raw.capability)
    ) {
      return {
        error: fail(
          'unsupported',
          `"${snapshot.definition.name}" has no ${raw.capability} capability`,
        ),
      };
    }
    if (!Object.hasOwn(CAPABILITIES[raw.capability].actions, raw.action)) {
      return { error: fail('unsupported', `${raw.capability} has no action "${raw.action}"`) };
    }
    const params = validateActionParams(raw.capability, raw.action, raw.params);
    if (!params.ok) return { error: fail('invalid_params', params.error) };
    if (!snapshot.availability.online) {
      return {
        error: fail('unavailable', snapshot.availability.reason ?? 'The device is offline'),
      };
    }
    const command = {
      entity: parts.entity,
      capability: raw.capability,
      action: raw.action,
      params: params.value,
    } as LocalCommand;
    return { deviceId: parts.device, command };
  }

  async #send(target: CommandTarget, command: LocalCommand): Promise<CommandResult> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<CommandResult>((resolve) => {
      timer = setTimeout(
        () => resolve(fail('timeout', `The device did not answer within ${this.#timeoutMs} ms`)),
        this.#timeoutMs,
      );
    });
    try {
      return await Promise.race([
        target.sendCommand(command).catch((error: unknown) => fail('device_error', String(error))),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  #sendCoalesced(
    target: CommandTarget,
    laneKey: string,
    command: LocalCommand,
  ): Promise<CommandResult> {
    let lane = this.#lanes.get(laneKey);
    if (!lane) {
      lane = { busy: false, queued: undefined };
      this.#lanes.set(laneKey, lane);
    }

    if (lane.busy) {
      // A newer value replaces the queued one; its senders get the newer one's result.
      return new Promise((resolve) => {
        const waiters = lane.queued?.waiters ?? [];
        waiters.push(resolve);
        lane.queued = { command, waiters };
      });
    }

    const run = async (current: LocalCommand): Promise<CommandResult> => {
      lane.busy = true;
      const result = await this.#send(target, current);
      const next = lane.queued;
      lane.queued = undefined;
      if (next) {
        void run(next.command).then((r) => next.waiters.forEach((w) => w(r)));
      } else {
        lane.busy = false;
        this.#lanes.delete(laneKey);
      }
      return result;
    };
    return run(command);
  }
}

function describe(raw: RawCommand): string {
  return `${raw.entityId} ${raw.capability}.${raw.action}`;
}

function originLabel(origin: CommandOrigin): string {
  switch (origin.kind) {
    case 'client':
      return origin.actor
        ? `${origin.actor.kind} "${origin.actor.name}" (${origin.connectionId})`
        : `client ${origin.connectionId}`;
    case 'automation':
      return `automation ${origin.automationId}`;
    case 'system':
      return 'system';
  }
}
