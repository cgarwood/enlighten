import { computed, type ComputedRef } from 'vue';
import type { CapabilityState, StatefulCapabilityType } from '@enlighten/core';
import { failureFor, live, pendingFor, type CommandFailure, type Pending } from './live.ts';

export interface EntityCapabilityView<C extends StatefulCapabilityType> {
  /** The entity's display name, or undefined while it is unknown. */
  name: ComputedRef<string | undefined>;
  /** The confirmed state reported by the device. */
  state: ComputedRef<CapabilityState<C> | undefined>;
  /** True when the control can be used: connected, and the device is online. */
  available: ComputedRef<boolean>;
  /** Why the control is unavailable, for display. */
  reason: ComputedRef<string | undefined>;
  pending: ComputedRef<Pending | undefined>;
  failure: ComputedRef<CommandFailure | undefined>;
}

/** Reactive view of one capability of one entity. */
export function useEntity<C extends StatefulCapabilityType>(
  entityId: () => string | undefined,
  capability: C,
): EntityCapabilityView<C> {
  const entity = computed(() => {
    const id = entityId();
    return id === undefined ? undefined : live.entities.get(id);
  });
  return {
    name: computed(() => entity.value?.definition.name),
    state: computed(
      () =>
        (entity.value?.state as Record<string, unknown> | undefined)?.[capability] as
          CapabilityState<C> | undefined,
    ),
    available: computed(
      () =>
        live.connection === 'connected' &&
        entity.value?.availability.online === true &&
        Object.hasOwn(entity.value.definition.capabilities, capability),
    ),
    reason: computed(() => {
      if (live.connection !== 'connected') return 'Not connected';
      if (!entity.value) return 'Not found';
      return entity.value.availability.online
        ? undefined
        : (entity.value.availability.reason ?? 'Offline');
    }),
    pending: computed(() => {
      const id = entityId();
      return id === undefined ? undefined : pendingFor(id, capability);
    }),
    failure: computed(() => {
      const id = entityId();
      return id === undefined ? undefined : failureFor(id, capability);
    }),
  };
}
