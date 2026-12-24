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
  validateBrowseResult,
  type BrowseResult,
  type CommandError,
  type LocalBrowseRequest,
  type CommandOrigin,
  type CommandResult,
  type CommandErrorCode,
  type LocalCommand,
} from '@enlighten/core';
import { silentLogger, type Logger } from '../logger.ts';
import type { StateStore } from '../state/store.ts';

/** Anything that can carry a command to a device; in practice, a driver process. */
export interface CommandTarget {
  /** `origin` is for targets inside the server (the system device); drivers never see it. */
  sendCommand(command: LocalCommand, origin?: CommandOrigin): Promise<CommandResult>;
  browse?: ((request: LocalBrowseRequest) => Promise<BrowseReply>) | undefined;
  fetchAsset?: ((path: string) => Promise<AssetReply>) | undefined;
  videoSource?: ((key: string) => Promise<VideoSourceReply>) | undefined;
}

/** A driver's browse answer, or why there is none. `result` is checked before use. */
export type BrowseReply = { ok: true; result: unknown } | { ok: false; error: CommandError };
/** How a driver opens a `video` entity's source, or why it can't. `source` is checked before use. */
export type VideoSourceReply = { ok: true; source: unknown } | { ok: false; error: CommandError };
export type AssetReply =
  { ok: true; contentType: string; data: Buffer } | { ok: false; error: CommandError };

export interface RawBrowse {
  entityId: string;
  path?: string | null | undefined;
  query?: string | undefined;
}

export type BrowseOutcome = { ok: true; result: BrowseResult } | CommandFailure;

/** Reading a large library can take longer than a command. */
const MIN_BROWSE_TIMEOUT_MS = 10_000;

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
  /**
   * Called for every valid command before it is sent; a failure refuses it. The service lock
   * uses this to refuse locked panels.
   */
  guard?: (command: RawCommand, origin: CommandOrigin) => CommandFailure | undefined;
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

export type CommandFailure = Extract<CommandResult, { ok: false }>;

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
  readonly #guard: CommandRouterOptions['guard'];

  constructor(options: CommandRouterOptions) {
    this.#guard = options.guard;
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
    const refused = this.#guard?.(raw, origin);
    if (refused) {
      this.#log.info(
        `Refused ${describe(raw)} from ${originLabel(origin)}: ${refused.error.message}`,
      );
      return refused;
    }
    this.#log.debug(`${describe(raw)} from ${originLabel(origin)}`);

    const target = this.#targetFor(deviceId);
    if (!target) return fail('unavailable', 'The device is not running');

    const coalesce = COALESCED_ACTIONS.has(`${command.capability}.${command.action}`);
    if (!coalesce) return this.#send(target, command, origin);
    return this.#sendCoalesced(target, `${raw.entityId}#${command.capability}`, command, origin);
  }

  /** Read one level of a `browse` entity's tree, checking the driver's answer. */
  async browse(raw: RawBrowse, origin: CommandOrigin): Promise<BrowseOutcome> {
    const parts = parseEntityId(raw.entityId);
    const snapshot = parts && this.#store.get(raw.entityId);
    if (!parts || !snapshot) return fail('unknown_entity', `No entity "${raw.entityId}"`);
    if (!Object.hasOwn(snapshot.definition.capabilities, 'browse')) {
      return fail('unsupported', `"${snapshot.definition.name}" can't be browsed`);
    }
    if (!snapshot.availability.online) {
      return fail('unavailable', snapshot.availability.reason ?? 'The device is offline');
    }
    const target = this.#targetFor(parts.device);
    if (!target?.browse) return fail('unavailable', 'The device is not running');
    this.#log.debug(`browse ${raw.entityId} ${raw.path ?? '(top)'} from ${originLabel(origin)}`);

    const reply = await this.#withTimeout(
      target.browse({
        entity: parts.entity,
        path: raw.path ?? null,
        ...(raw.query?.trim() ? { query: raw.query.trim() } : {}),
      }),
      Math.max(this.#timeoutMs, MIN_BROWSE_TIMEOUT_MS),
    );
    if (!reply.ok) return reply;
    const checked = validateBrowseResult(reply.result);
    if (!checked.ok) {
      this.#log.warn(`${raw.entityId} answered a browse with something invalid: ${checked.error}`);
      return fail('device_error', 'The driver gave an answer that could not be used');
    }
    return { ok: true, result: checked.value };
  }

  async #withTimeout<T extends { ok: boolean }>(
    work: Promise<T>,
    timeoutMs: number,
  ): Promise<T | CommandFailure> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<CommandFailure>((resolve) => {
      timer = setTimeout(
        () => resolve(fail('timeout', `The device did not answer within ${timeoutMs} ms`)),
        timeoutMs,
      );
    });
    try {
      return await Promise.race([
        work.catch((error: unknown) => fail('device_error', String(error))),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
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

  #send(
    target: CommandTarget,
    command: LocalCommand,
    origin: CommandOrigin,
  ): Promise<CommandResult> {
    return this.#withTimeout(target.sendCommand(command, origin), this.#timeoutMs);
  }

  #sendCoalesced(
    target: CommandTarget,
    laneKey: string,
    command: LocalCommand,
    origin: CommandOrigin,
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
      const result = await this.#send(target, current, origin);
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

export function originLabel(origin: CommandOrigin): string {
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
