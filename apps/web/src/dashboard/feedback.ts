/**
 * What became of the commands a button sent. A button with `tap` acts on entities that aren't
 * its own, so it can't read its state off them: another control may be using the same ones.
 * It follows its own commands instead.
 */
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import type { CapabilityType, EntityId, RunState } from '@enlighten/core';
import { failureFor, live, pendingFor, serverNow } from '../lib/live.ts';

/** One `call` action, as run. */
export interface SentCommand {
  capability: CapabilityType;
  /** Undefined when the reference names nothing, so nothing was sent. */
  entityId: EntityId | undefined;
  commandId: string | undefined;
}

/** How long a failure stays up. */
const SHOW_MS = 6_000;
/** Allowance for the panel's clock when telling a new run of a script from the last one. */
const CLOCK_SLACK_MS = 2_000;

export function commandPending(command: SentCommand): boolean {
  const { entityId, capability, commandId } = command;
  return entityId !== undefined && pendingFor(entityId, capability)?.commandId === commandId;
}

export function commandFailure(command: SentCommand): string | undefined {
  const { entityId, capability, commandId } = command;
  if (entityId === undefined) return 'Not set up';
  const failure = failureFor(entityId, capability);
  return failure?.commandId === commandId ? failure?.message : undefined;
}

export function useFeedback() {
  const press = shallowRef<{ sent: SentCommand[]; at: number }>();
  const failure = ref<string>();
  let timer: number | undefined;

  /** The state of the script or automation a `run.start` in this press began. */
  function runOf(command: SentCommand, at: number): RunState | undefined {
    if (command.capability !== 'run' || command.entityId === undefined) return undefined;
    const run = live.entities.get(command.entityId)?.state.run as RunState | undefined;
    // An older run's outcome isn't this press's.
    return run && (run.startedAt ?? 0) >= at - CLOCK_SLACK_MS ? run : undefined;
  }

  /** Waiting for a device to confirm, or for a script to finish. */
  const pending = computed(() => {
    const { sent, at } = press.value ?? { sent: [], at: 0 };
    return sent.some((c) => commandPending(c) || runOf(c, at)?.state === 'running');
  });

  const problem = computed(() => {
    const { sent, at } = press.value ?? { sent: [], at: 0 };
    for (const command of sent) {
      const run = runOf(command, at);
      const message =
        commandFailure(command) ??
        (run?.state === 'failed' ? (run.message ?? 'Failed') : undefined);
      if (message === undefined) continue;
      const name = command.entityId && live.entities.get(command.entityId)?.definition.name;
      return sent.length > 1 && name ? `${name}: ${message}` : message;
    }
    return undefined;
  });

  function show(message: string | undefined) {
    window.clearTimeout(timer);
    failure.value = message;
    if (message !== undefined)
      timer = window.setTimeout(() => (failure.value = undefined), SHOW_MS);
  }
  watch(problem, (message) => message !== undefined && show(message), { flush: 'sync' });
  onScopeDispose(() => window.clearTimeout(timer));

  return {
    pending,
    failure,
    /** Follow the commands of a new press, and forget the last one's. */
    follow(sent: SentCommand[]) {
      press.value = undefined;
      show(undefined);
      if (sent.length > 0) press.value = { sent, at: serverNow() };
    },
  };
}
