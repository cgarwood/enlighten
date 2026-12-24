/**
 * What every widget needs from the dashboard it is on, and the per-widget composable that
 * evaluates its config against live state.
 */
import { computed, inject, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import type {
  CapabilityType,
  EntityId,
  EntitySnapshot,
  RunState,
  StatefulCapabilityType,
} from '@enlighten/core';
import {
  WIDGETS,
  entityView,
  evaluateBoolean,
  evaluateValue,
  slotRef,
  tokenValue,
  type Action,
  type Breakpoint,
  type EntityView,
  type ResolvedDashboard,
  type Step,
  type WidgetConfig,
  type WidgetScope,
  type WidgetSpec,
} from '@enlighten/core/dashboard';
import { confirmationOf, useFeedback, type SentCommand } from './feedback.ts';
import { failureFor, live, pendingFor, sendCommand, type SendOptions } from '../lib/live.ts';

export const hasManualSteps = (run: RunState | undefined): boolean =>
  run?.steps.some((step) => step.manual) ?? false;

/** Run dashboard actions; shared by widgets, the shell and presets. */
export function runActions(
  runtime: Pick<
    DashboardRuntime,
    'resolve' | 'navigate' | 'report' | 'standby' | 'lock' | 'help' | 'followSequence' | 'overview'
  >,
  actions: Action | Action[],
  entity?: string,
): SentCommand[] {
  const sent: SentCommand[] = [];
  for (const action of Array.isArray(actions) ? actions : [actions]) {
    switch (action.action) {
      case 'navigate':
        runtime.navigate(action.page);
        break;
      case 'standby':
        runtime.standby();
        break;
      case 'lock':
        runtime.lock();
        break;
      case 'help':
        runtime.help(action.topic);
        break;
      case 'overview':
        runtime.overview(action.room);
        break;
      case 'call': {
        const ref = action.entity ?? entity;
        const id = ref === undefined ? undefined : runtime.resolve(ref);
        const [capability, name] = action.call.split('.') as [CapabilityType, string];
        if (!id) {
          runtime.report(`Tap: no entity for ${action.call}`);
          sent.push({ entityId: undefined, capability, commandId: undefined });
          break;
        }
        // A script with jobs for someone to do shows its list, whatever started it.
        const snapshot = live.entities.get(id) as EntitySnapshot | undefined;
        if (action.call === 'run.start' && hasManualSteps(snapshot?.state.run)) {
          runtime.followSequence({ title: snapshot!.definition.name, entityId: id });
          break;
        }
        const params = action.params ?? {};
        const confirmedBy = confirmationOf(action.call, params);
        const commandId = sendCommand(
          { entityId: id, capability, action: name, params } as never,
          confirmedBy ? { confirmedBy } : {},
        );
        sent.push({ entityId: id, capability, commandId });
        break;
      }
      case 'none':
        break;
    }
  }
  return sent;
}

export interface DashboardRuntime {
  dashboard: Ref<ResolvedDashboard>;
  breakpoint: Ref<Breakpoint>;
  resolve(ref: string): EntityId | undefined;
  navigate(page: string): void;
  /** Ask the operator to confirm; resolves false if they cancel. */
  confirm(message: string): Promise<boolean>;
  /** A template failed at run time: shown once in the console, not to the operator. */
  report(message: string): void;
  /**
   * Run actions in order. `entity` is the default for `call` actions that name none. Returns
   * the commands sent, so a caller can follow what becomes of them (see feedback.ts).
   */
  run(actions: Action | Action[], entity?: string): SentCommand[];
  /** Show the standby screen. */
  standby(): void;
  /** Lock the panel. */
  lock(): void;
  /** Open help at `topic`, or at the current page's topic. */
  help(topic?: string): void;
  /** Open the building overview, or one room's page of it. */
  overview(room?: string): void;
  /**
   * Show one help topic as a guide, whether or not the dashboard lists it: a manual step's or a
   * checklist item's. With `done`, the guide offers "Mark as done".
   */
  guide(topic: string, done?: () => void): void;
  /** Start a preset's steps, showing their progress. */
  startSequence(sequence: SequenceRequest): void;
  /** Start a script on the server, showing its progress. */
  followSequence(request: FollowRequest): void;
}

interface ProgressScreen {
  title: string;
  note?: string | undefined;
  openLabel?: string | undefined;
  page?: string | undefined;
  color?: string | undefined;
}

export interface SequenceRequest extends ProgressScreen {
  steps: Step[];
}

export interface FollowRequest extends ProgressScreen {
  /** A script or automation: an entity with a `run` capability. */
  entityId: EntityId;
  /** Show the run in progress, without starting one. */
  join?: boolean | undefined;
}

export const RUNTIME: InjectionKey<DashboardRuntime> = Symbol('dashboard');

export function useRuntime(): DashboardRuntime {
  const runtime = inject(RUNTIME);
  if (!runtime) throw new Error('Widget rendered outside a dashboard');
  return runtime;
}

export function viewOf(id: EntityId | undefined): EntityView | null {
  if (id === undefined) return null;
  const snapshot = live.entities.get(id) as EntitySnapshot | undefined;
  return snapshot ? entityView(snapshot) : null;
}

/** The room an entity is in, as its definition says. */
export function roomOf(id: EntityId | undefined): { id: string; name: string } | null {
  if (id === undefined) return null;
  return (live.entities.get(id) as EntitySnapshot | undefined)?.definition.room ?? null;
}

/** The entities in a room among those this panel has loaded. */
export function roomEntities(room: string): string[] {
  return [...live.entities.values()]
    .filter((s) => (s as EntitySnapshot).definition.room?.id === room)
    .map((s) => s.definition.id);
}

/** Why an entity can't be used right now, in a few words; undefined when it can. */
export function unavailableReason(id: EntityId | undefined): string | undefined {
  // The reference names no device or alias there is: it was removed, or there's a typo.
  if (id === undefined) return 'Not set up';
  if (live.connection !== 'connected') return 'Not connected';
  const availability = live.entities.get(id)?.availability;
  if (!availability) return 'Not found';
  return availability.online ? undefined : (availability.reason ?? 'Offline');
}

/** One slot of a widget: the entity bound to it and helpers for one of its capabilities. */
export interface SlotHandle {
  /** The config names an entity for this slot, whether or not there is one. */
  configured: ComputedRef<boolean>;
  id: ComputedRef<EntityId | undefined>;
  snapshot: ComputedRef<EntitySnapshot | undefined>;
  has(capability: CapabilityType): boolean;
  state<T = Record<string, unknown>>(capability: StatefulCapabilityType): T | undefined;
  /** Connected, entity known and online. */
  available: ComputedRef<boolean>;
  /** Why it can't be used, in a few words. Undefined when it can, or isn't configured. */
  reason: ComputedRef<string | undefined>;
  /** The value a pending command asked for (undefined for commands without one). */
  pending(capability: CapabilityType): unknown;
  /** A command is waiting for the device to confirm it. */
  isPending(capability: CapabilityType): boolean;
  failure(capability: CapabilityType): string | undefined;
  send(
    capability: CapabilityType,
    action: string,
    params?: Record<string, unknown>,
    options?: SendOptions,
  ): void;
}

export function useWidget(widget: () => WidgetConfig) {
  const runtime = useRuntime();
  const spec = computed<WidgetSpec | undefined>(() => {
    const type = widget().type;
    return Object.hasOwn(WIDGETS, type) ? (WIDGETS as Record<string, WidgetSpec>)[type] : undefined;
  });

  const handles = new Map<string, SlotHandle>();
  function slot(name: string): SlotHandle {
    let handle = handles.get(name);
    if (handle) return handle;
    const ref = computed(() => slotRef(widget(), name));
    const id = computed(() => (ref.value === undefined ? undefined : runtime.resolve(ref.value)));
    const snapshot = computed(() =>
      id.value === undefined
        ? undefined
        : (live.entities.get(id.value) as EntitySnapshot | undefined),
    );
    handle = {
      configured: computed(() => ref.value !== undefined),
      id,
      snapshot,
      has: (capability) => Object.hasOwn(snapshot.value?.definition.capabilities ?? {}, capability),
      state: <T>(capability: StatefulCapabilityType) =>
        (snapshot.value?.state as Record<string, unknown> | undefined)?.[capability] as
          T | undefined,
      available: computed(
        () => live.connection === 'connected' && snapshot.value?.availability.online === true,
      ),
      reason: computed(() => {
        if (ref.value === undefined) return undefined;
        return unavailableReason(id.value);
      }),
      pending: (capability) => (id.value ? pendingFor(id.value, capability)?.target : undefined),
      isPending: (capability) =>
        id.value ? pendingFor(id.value, capability) !== undefined : false,
      failure: (capability) => (id.value ? failureFor(id.value, capability)?.message : undefined),
      send(capability, action, params = {}, options = {}) {
        if (!id.value) return;
        sendCommand({ entityId: id.value, capability, action, params } as never, options);
      },
    };
    handles.set(name, handle);
    return handle;
  }

  // Expressions see `self` and each slot; getters keep reads lazy and reactive.
  const slots: Record<string, EntityView | null> = {};
  for (const name of Object.keys(spec.value?.slots ?? {})) {
    Object.defineProperty(slots, name, {
      enumerable: true,
      get: () => viewOf(slot(name).id.value),
    });
  }
  const scope: WidgetScope = {
    entity: (ref) => viewOf(runtime.resolve(ref)),
    room: (ref) => roomOf(runtime.resolve(ref)),
    roomEntities,
    get self() {
      const ref = widget().entity;
      return ref === undefined ? null : viewOf(runtime.resolve(ref));
    },
    slots,
    onError: (message) => runtime.report(message),
  };

  /** The value of a dynamic config key, or `fallback`. */
  const value = <T = unknown>(key: string, fallback?: T): T =>
    (evaluateValue(widget()[key], scope) ?? fallback) as T;
  const text = (key: string, fallback = ''): string => {
    const result = value<unknown>(key);
    return result === undefined || result === null ? fallback : String(result);
  };
  const bool = (key: string, fallback: boolean): boolean =>
    evaluateBoolean(widget()[key], scope) ?? fallback;
  /** Evaluate any dynamic value written inside the widget (e.g. an option's label). */
  const evaluate = (raw: unknown) => evaluateValue(raw, scope);
  const evaluateBool = (raw: unknown, fallback: boolean) => evaluateBoolean(raw, scope) ?? fallback;

  /** Run tap actions; returns false when the widget has none, so it can do its default. */
  async function run(actions: Action | Action[] | undefined): Promise<boolean> {
    if (actions === undefined) return false;
    feedback.follow(runtime.run(actions, widget().entity));
    return true;
  }

  // What the widget's own `tap` does, which its slots don't show.
  const feedback = useFeedback();
  /** Why tapping can't do anything: everything it acts on is out of reach. */
  const tapReason = computed(() => {
    const tap = widget().tap;
    if (tap === undefined) return undefined;
    let first: string | undefined;
    for (const action of Array.isArray(tap) ? tap : [tap]) {
      if (action.action === 'none') continue;
      if (action.action !== 'call') return undefined;
      const ref = action.entity ?? widget().entity;
      const reason = unavailableReason(ref === undefined ? undefined : runtime.resolve(ref));
      // One device being off mustn't keep "Room off" from reaching the others.
      if (reason === undefined) return undefined;
      first ??= reason;
    }
    return first;
  });
  const tap = { reason: tapReason, pending: feedback.pending, failure: feedback.failure };

  /** Ask first when the widget's `confirm` says so. */
  async function confirmed(): Promise<boolean> {
    const confirm = widget().confirm;
    if (!confirm) return true;
    const title = text('title');
    return runtime.confirm(
      typeof confirm === 'string' ? confirm : title ? `${title}?` : 'Are you sure?',
    );
  }

  return {
    runtime,
    spec,
    slot,
    scope,
    value,
    text,
    bool,
    evaluate,
    evaluateBool,
    run,
    tap,
    confirmed,
  };
}

export type WidgetContext = ReturnType<typeof useWidget>;

/** `$token` → `var(--token)`, for colours and styles. */
export const css = (value: unknown): string | undefined => {
  const out = tokenValue(value);
  return out === undefined || out === null || out === '' ? undefined : String(out);
};
