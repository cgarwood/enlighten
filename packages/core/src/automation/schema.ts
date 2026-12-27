/**
 * The automation config format, modelled on Home Assistant's automation and script YAML so it
 * reads familiarly to anyone who has written those. See docs/automations.md for the reference.
 *
 * Files in the config folder (the same folder as dashboards, so `entities.yaml` aliases work
 * here too):
 *
 * - `automations/<id>.yaml`: an automation ({@link AutomationConfig}): triggers, conditions,
 *   actions
 * - `scripts/<id>.yaml`: a script ({@link ScriptConfig}): actions run on request
 * - `scenes/<id>.yaml`: a scene ({@link SceneConfig}): target states recalled together
 * - `service-lock.yaml`: which panels the service lock applies to ({@link ServiceLockFile})
 *
 * A file holds one item, whose id is the file name unless it gives `id`, or a list of items
 * that each give `id`.
 *
 * Differences from Home Assistant: entities are named with `entity` (an alias, `device/key` or
 * full id) instead of `entity_id`; an action is `capability.action` (`mute.set`) with its
 * parameters in `data`; templates use Enlighten's expression language (`{{ state('vip1') }}`),
 * not Jinja. Templates in an automation's conditions and actions can read what fired it as
 * `trigger` (`{{ trigger.value / 127 }}`), as in Home Assistant.
 */
import { z } from 'zod';
import { EVENT_FILTERS, type EventCapabilityType } from '../capabilities.ts';

const Id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'use lowercase letters, digits, - and _ (e.g. "room_on")');

const Ref = z.string().min(1);
/** One entity or several. */
export const EntityRefs = z.union([Ref, z.array(Ref).min(1)]);
export type EntityRefs = z.infer<typeof EntityRefs>;

/** A room by its id (Admin › Rooms), e.g. `kids-room`. */
export const RoomRef = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*$/, 'a room id such as kids-room (see Admin › Rooms)');
/** One room or several. */
export const RoomRefs = z.union([RoomRef, z.array(RoomRef).min(1)]);
export type RoomRefs = z.infer<typeof RoomRefs>;

/**
 * What an action is sent to: entities, and every entity in some rooms that has the action's
 * capability (Home Assistant's `area_id`). At least one of them.
 */
export const ActionTarget = z
  .strictObject({ entity: EntityRefs.optional(), room: RoomRefs.optional() })
  .refine((t) => t.entity !== undefined || t.room !== undefined, {
    message: 'give entity, room or both',
  });
export type ActionTarget = z.infer<typeof ActionTarget>;

const Scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const Scalars = z.union([Scalar, z.array(Scalar).min(1)]);

/** A dotted path into an entity, e.g. `mute.muted`; defaults to the entity's main value. */
const ValuePath = z.string().regex(/^[a-z][\w-]*(\.[\w-]+)*$/, 'a path such as mute.muted');

/**
 * For whoever edits the file; nothing reads it. The browser editor moves YAML comments here,
 * since it writes whole files and comments would otherwise be lost.
 */
const Notes = z.string().optional();

const Template = z.string().includes('{{', { message: 'a template, e.g. "{{ state(\'vip1\') }}"' });

/**
 * Check with the schema `pick` chooses for the input. Unlike a union, the errors are the chosen
 * schema's own, so they say what is actually wrong.
 */
function dispatch<T>(pick: (input: unknown) => z.ZodType): z.ZodType<T> {
  return z.unknown().transform((input, ctx) => {
    const result = pick(input).safeParse(input);
    if (!result.success) {
      for (const issue of result.error.issues)
        ctx.issues.push({ ...issue, input: issue.input } as never);
      return z.NEVER;
    }
    return result.data as T;
  }) as unknown as z.ZodType<T>;
}

/** One value or a list of them. */
export function oneOrMany<T extends z.ZodType>(inner: T): z.ZodType<z.output<T> | z.output<T>[]> {
  let list: z.ZodType | undefined;
  return dispatch((input) => (Array.isArray(input) ? (list ??= z.array(inner)) : inner));
}

// ---------- Durations and times ----------

const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const;
const UNITS = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/;
const CLOCK = /^(\d+):([0-5]\d)(?::([0-5]\d(?:\.\d+)?))?$/;

/**
 * A length of time: seconds as a number, text such as `30s`, `10m`, `1h` or `500ms`, a clock
 * duration `HH:MM` or `HH:MM:SS` (as Home Assistant writes them), or
 * `{ hours, minutes, seconds, milliseconds }`.
 */
export const Duration = z.union([
  z.number().nonnegative(),
  z.string().refine((s) => UNITS.test(s) || CLOCK.test(s), {
    message: 'write a duration such as 30s, 10m, 1h or 00:01:30',
  }),
  z
    .strictObject({
      hours: z.number().nonnegative().optional(),
      minutes: z.number().nonnegative().optional(),
      seconds: z.number().nonnegative().optional(),
      milliseconds: z.number().nonnegative().optional(),
    })
    .refine((d) => Object.keys(d).length > 0, { message: 'give hours, minutes or seconds' }),
]);
export type Duration = z.infer<typeof Duration>;

/** A duration in milliseconds. */
export function durationToMs(value: Duration): number {
  if (typeof value === 'number') return value * 1000;
  if (typeof value === 'object') {
    return (
      (value.hours ?? 0) * 3_600_000 +
      (value.minutes ?? 0) * 60_000 +
      (value.seconds ?? 0) * 1000 +
      (value.milliseconds ?? 0)
    );
  }
  const units = UNITS.exec(value);
  if (units) return Number(units[1]) * UNIT_MS[units[2] as keyof typeof UNIT_MS];
  const clock = CLOCK.exec(value)!;
  return Number(clock[1]) * 3_600_000 + Number(clock[2]) * 60_000 + Number(clock[3] ?? 0) * 1000;
}

/** A time of day on the server's clock, `HH:MM` or `HH:MM:SS`, 24-hour. */
export const TimeOfDay = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'a 24-hour time such as 07:00 or 21:30:00');

/** Seconds since midnight. */
export function timeOfDaySeconds(time: string): number {
  const [h, m, s] = time.split(':').map(Number) as [number, number, number?];
  return h * 3600 + m * 60 + (s ?? 0);
}

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const Weekdays = oneOrMany(z.enum(WEEKDAYS));

// ---------- Triggers ----------

const triggerBase = {
  notes: Notes,
  /** `false` turns this trigger off without deleting it. */
  enabled: z.boolean().optional(),
};

export const StateTrigger = z.strictObject({
  trigger: z.literal('state'),
  ...triggerBase,
  entity: EntityRefs,
  value: ValuePath.optional(),
  from: Scalars.optional(),
  to: Scalars.optional(),
  not_from: Scalars.optional(),
  not_to: Scalars.optional(),
  /** Fire only once the new value has held this long. */
  for: Duration.optional(),
});

export const NumericStateTrigger = z
  .strictObject({
    trigger: z.literal('numeric_state'),
    ...triggerBase,
    entity: EntityRefs,
    value: ValuePath.optional(),
    above: z.number().optional(),
    below: z.number().optional(),
    for: Duration.optional(),
  })
  .refine((t) => t.above !== undefined || t.below !== undefined, {
    message: 'give above, below or both',
  });

export const TimeTrigger = z.strictObject({
  trigger: z.literal('time'),
  ...triggerBase,
  at: oneOrMany(TimeOfDay),
  /** Only on these days; every day when absent. */
  weekday: Weekdays.optional(),
});

export const TemplateTrigger = z.strictObject({
  trigger: z.literal('template'),
  ...triggerBase,
  /** Fires when this turns true. */
  value_template: Template,
  for: Duration.optional(),
});

/** When the server starts (Home Assistant's `homeassistant` trigger with `event: start`). */
export const StartupTrigger = z.strictObject({ trigger: z.literal('startup'), ...triggerBase });

/** When a device connects or disconnects, or has a problem: offline though it should be on. */
export const DeviceTrigger = z.strictObject({
  trigger: z.literal('device'),
  ...triggerBase,
  /** The device's id or the slug of its label, as in `device/key` references. */
  device: z.string().min(1),
  to: z.enum(['connected', 'disconnected', 'problem']),
  for: Duration.optional(),
});

/**
 * An incoming protocol message: `trigger: midi`, `dmx` or `rosstalk`, with the capability's
 * filter fields (`type: noteOn, channel: 3, note: 19`) on the entity that receives it
 * (`midi-1/midi`). The trigger is also the listener: no separate setup says what to watch.
 */
const eventTrigger = <C extends EventCapabilityType>(capability: C) =>
  z.strictObject({
    trigger: z.literal(capability),
    ...triggerBase,
    entity: EntityRefs,
    ...EVENT_FILTERS[capability],
  });
export const MidiTrigger = eventTrigger('midi');
export const DmxTrigger = eventTrigger('dmx');
export const RossTalkTrigger = eventTrigger('rosstalk');
export type EventTrigger =
  z.infer<typeof MidiTrigger> | z.infer<typeof DmxTrigger> | z.infer<typeof RossTalkTrigger>;

/** A trigger's filter: everything but the keys every event trigger has. */
export function eventTriggerFilter(trigger: EventTrigger): Record<string, unknown> {
  const { trigger: _kind, enabled: _enabled, entity: _entity, notes: _notes, ...filter } = trigger;
  return filter;
}

export const Trigger = z.discriminatedUnion('trigger', [
  StateTrigger,
  NumericStateTrigger,
  TimeTrigger,
  TemplateTrigger,
  StartupTrigger,
  DeviceTrigger,
  MidiTrigger,
  DmxTrigger,
  RossTalkTrigger,
]);
export type Trigger = z.infer<typeof Trigger>;

// ---------- Conditions ----------

const conditionBase = {
  notes: Notes,
  alias: z.string().optional(),
  enabled: z.boolean().optional(),
};

export const StateCondition = z.strictObject({
  condition: z.literal('state'),
  ...conditionBase,
  entity: EntityRefs,
  value: ValuePath.optional(),
  /** One value, or a list of which any may match. */
  state: Scalars,
  /** With several entities: all must match (default) or any. */
  match: z.enum(['all', 'any']).optional(),
});

export const NumericStateCondition = z
  .strictObject({
    condition: z.literal('numeric_state'),
    ...conditionBase,
    entity: EntityRefs,
    value: ValuePath.optional(),
    above: z.number().optional(),
    below: z.number().optional(),
  })
  .refine((c) => c.above !== undefined || c.below !== undefined, {
    message: 'give above, below or both',
  });

/** A window of the day; `after: 22:00, before: 06:00` spans midnight. */
export const TimeCondition = z
  .strictObject({
    condition: z.literal('time'),
    ...conditionBase,
    after: TimeOfDay.optional(),
    before: TimeOfDay.optional(),
    weekday: Weekdays.optional(),
  })
  .refine((c) => c.after ?? c.before ?? c.weekday, { message: 'give after, before or weekday' });

export const TemplateCondition = z.strictObject({
  condition: z.literal('template'),
  ...conditionBase,
  value_template: Template,
});

export interface LogicCondition {
  condition: 'and' | 'or' | 'not';
  notes?: string | undefined;
  alias?: string | undefined;
  enabled?: boolean | undefined;
  conditions: Condition | Condition[];
}

export type Condition =
  | z.infer<typeof StateCondition>
  | z.infer<typeof NumericStateCondition>
  | z.infer<typeof TimeCondition>
  | z.infer<typeof TemplateCondition>
  | LogicCondition
  /** A template on its own is shorthand for a template condition. */
  | string;

export const Condition: z.ZodType<Condition> = z.lazy(() =>
  dispatch<Condition>((input) => (typeof input === 'string' ? Template : ConditionObject)),
);

const ConditionObject: z.ZodType<Exclude<Condition, string>> = z.lazy(() =>
  z.discriminatedUnion('condition', [
    StateCondition,
    NumericStateCondition,
    TimeCondition,
    TemplateCondition,
    z.strictObject({
      condition: z.enum(['and', 'or', 'not']),
      ...conditionBase,
      conditions: oneOrMany(Condition),
    }),
  ]),
);

/** One condition or a list, all of which must hold. */
export const Conditions = oneOrMany(Condition);

// ---------- Actions ----------

/** Keys every action accepts. */
const actionBase = {
  notes: Notes,
  /** Its name in logs and on the progress screen, e.g. "Powering the amplifiers". */
  alias: z.string().max(200).optional(),
  /** `false` skips it without deleting it. */
  enabled: z.boolean().optional(),
  /** Go on with the next action when this one fails. */
  continue_on_error: z.boolean().optional(),
  /** A name for `after`. Top-level steps only. */
  id: Id.optional(),
  /**
   * Run beside the other steps, once these earlier ones are done (`[]`: from the start), instead
   * of after everything before it. The steps after it don't wait for it. Top-level steps only.
   */
  after: oneOrMany(Id).optional(),
};

const waitBase = {
  /** Give up waiting after this long. Without it, wait as long as it takes. */
  timeout: Duration.optional(),
  /**
   * On timeout: go on (default, as in Home Assistant) or stop the run as failed. With
   * `on_timeout: retry`, what happens once the retries have run out (default: stop).
   */
  continue_on_timeout: z.boolean().optional(),
  /**
   * On timeout: `continue` with the next step, `abort` the run as failed, or `retry`: resend the
   * step before the wait (or from `retry_from`) and wait again, up to `retries` times.
   */
  on_timeout: z.enum(['continue', 'abort', 'retry']).optional(),
  /** How many times `on_timeout: retry` resends (default 2). */
  retries: z.number().int().min(1).max(10).optional(),
  /**
   * Resend from this earlier step of the same list, named by its `alias` (or, among top-level
   * steps, its `id`), instead of only the step just before the wait.
   */
  retry_from: z.string().min(1).max(200).optional(),
};

/** What the wait keys can't say one by one. */
function checkWait(
  wait: {
    timeout?: unknown;
    on_timeout?: string | undefined;
    continue_on_timeout?: boolean | undefined;
    retries?: number | undefined;
    retry_from?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  const problem = (key: string, message: string) =>
    ctx.addIssue({ code: 'custom', path: [key], message });
  if (wait.on_timeout !== undefined && wait.timeout === undefined) {
    problem('on_timeout', 'on_timeout needs a timeout: without one the wait never times out');
  }
  if (wait.on_timeout !== undefined && wait.on_timeout !== 'retry') {
    if (wait.continue_on_timeout !== undefined) {
      problem(
        'continue_on_timeout',
        `on_timeout: ${wait.on_timeout} already says what happens; leave out continue_on_timeout`,
      );
    }
  }
  if (wait.on_timeout !== 'retry') {
    for (const key of ['retries', 'retry_from'] as const) {
      if (wait[key] !== undefined) problem(key, `${key} only works with on_timeout: retry`);
    }
  }
}

export interface CallAction {
  action: string;
  target: ActionTarget;
  data?: Record<string, unknown> | undefined;
}
export interface DelayAction {
  delay: Duration;
}
export interface WaitTemplateAction {
  wait_template: string;
  timeout?: Duration | undefined;
  continue_on_timeout?: boolean | undefined;
  on_timeout?: 'continue' | 'abort' | 'retry' | undefined;
  retries?: number | undefined;
  retry_from?: string | undefined;
}
export interface WaitTriggerAction {
  wait_for_trigger: Trigger | Trigger[];
  timeout?: Duration | undefined;
  continue_on_timeout?: boolean | undefined;
  on_timeout?: 'continue' | 'abort' | 'retry' | undefined;
  retries?: number | undefined;
  retry_from?: string | undefined;
}
export interface IfAction {
  if: Condition | Condition[];
  then: Action | Action[];
  else?: Action | Action[] | undefined;
}
export interface ChooseAction {
  choose: {
    notes?: string | undefined;
    alias?: string | undefined;
    conditions: Condition | Condition[];
    sequence: Action | Action[];
  }[];
  default?: Action | Action[] | undefined;
}
export interface RepeatAction {
  repeat: {
    count?: number | undefined;
    while?: Condition | Condition[] | undefined;
    until?: Condition | Condition[] | undefined;
    sequence: Action | Action[];
  };
}
export interface ParallelAction {
  parallel: Action[];
}
export interface SequenceAction {
  sequence: Action | Action[];
}
export interface SceneAction {
  scene: string;
}
export interface StopAction {
  stop: string;
  error?: boolean | undefined;
}
/** Something a person does, and ticks off on a panel. Top-level steps only. */
export interface ManualAction {
  manual: string;
  help?: string | undefined;
  until?: string | undefined;
  optional?: boolean | undefined;
}
export type ConditionAction = Exclude<Condition, string>;

interface ActionCommon {
  notes?: string | undefined;
  alias?: string | undefined;
  enabled?: boolean | undefined;
  continue_on_error?: boolean | undefined;
  id?: string | undefined;
  after?: string | string[] | undefined;
}

export type Action = ActionCommon &
  (
    | CallAction
    | DelayAction
    | WaitTemplateAction
    | WaitTriggerAction
    | IfAction
    | ChooseAction
    | RepeatAction
    | ParallelAction
    | SequenceAction
    | SceneAction
    | StopAction
    | ManualAction
    | ConditionAction
  );

const Actions: z.ZodType<Action | Action[]> = z.lazy(() => oneOrMany(Action));

/** Which schema checks an action, chosen by the key that says what it does. */
const ACTION_KINDS: [key: string, schema: () => z.ZodType][] = [
  [
    'action',
    () =>
      z.strictObject({
        ...actionBase,
        action: z
          .string()
          .regex(/^[a-z-]+\.[a-zA-Z]+$/, 'write it as capability.action, e.g. mute.set'),
        target: ActionTarget,
        data: z.record(z.string(), z.unknown()).optional(),
      }),
  ],
  ['delay', () => z.strictObject({ ...actionBase, delay: Duration })],
  [
    'wait_template',
    () =>
      z
        .strictObject({ ...actionBase, ...waitBase, wait_template: Template })
        .superRefine(checkWait),
  ],
  [
    'wait_for_trigger',
    () =>
      z
        .strictObject({ ...actionBase, ...waitBase, wait_for_trigger: oneOrMany(Trigger) })
        .superRefine(checkWait),
  ],
  [
    'if',
    () =>
      z.strictObject({ ...actionBase, if: Conditions, then: Actions, else: Actions.optional() }),
  ],
  [
    'choose',
    () =>
      z.strictObject({
        ...actionBase,
        choose: z
          .array(
            z.strictObject({
              notes: Notes,
              alias: z.string().optional(),
              conditions: Conditions,
              sequence: Actions,
            }),
          )
          .min(1),
        default: Actions.optional(),
      }),
  ],
  [
    'repeat',
    () =>
      z.strictObject({
        ...actionBase,
        repeat: z
          .strictObject({
            count: z.number().int().min(0).max(10_000).optional(),
            while: Conditions.optional(),
            until: Conditions.optional(),
            sequence: Actions,
          })
          .refine((r) => [r.count, r.while, r.until].filter((x) => x !== undefined).length === 1, {
            message: 'give exactly one of count, while or until',
          }),
      }),
  ],
  ['parallel', () => z.strictObject({ ...actionBase, parallel: z.array(Action).min(1) })],
  ['sequence', () => z.strictObject({ ...actionBase, sequence: Actions })],
  ['scene', () => z.strictObject({ ...actionBase, scene: Ref })],
  [
    'stop',
    () => z.strictObject({ ...actionBase, stop: z.string(), error: z.boolean().optional() }),
  ],
  [
    'manual',
    () =>
      z.strictObject({
        ...actionBase,
        /** What to do, e.g. "Switch on the video rack". */
        manual: z.string().min(1).max(200),
        /** The help topic that shows how, e.g. `equipment/sound#turn-on`. */
        help: z.string().min(1).max(200).optional(),
        /** Ticks itself off when this is true. */
        until: Template.optional(),
        /** The run doesn't wait for it, and can end without it. */
        optional: z.boolean().optional(),
      }),
  ],
  // An inline condition stops the run (quietly, as done) when it is false.
  ['condition', () => Condition],
];
const actionSchemas = new Map<string, z.ZodType>();

/** The key that says what an action does, or undefined when it has none of them. */
export function actionKind(action: object): string | undefined {
  return ACTION_KINDS.find(([key]) => Object.hasOwn(action, key))?.[0];
}

export const Action: z.ZodType<Action> = z.lazy(() =>
  z.unknown().transform((input, ctx) => {
    const kind =
      typeof input === 'object' && input !== null && !Array.isArray(input)
        ? actionKind(input)
        : undefined;
    if (!kind) {
      ctx.issues.push({
        code: 'custom',
        input,
        message: `an action needs one of: ${ACTION_KINDS.map(([key]) => key).join(', ')}`,
      });
      return z.NEVER;
    }
    let schema = actionSchemas.get(kind);
    if (!schema) {
      schema = ACTION_KINDS.find(([key]) => key === kind)![1]();
      actionSchemas.set(kind, schema);
    }
    const result = schema.safeParse(input);
    if (!result.success) {
      for (const issue of result.error.issues)
        ctx.issues.push({ ...issue, input: issue.input } as never);
      return z.NEVER;
    }
    return result.data as Action;
  }),
);

// ---------- Files ----------

/**
 * What happens when a routine is started while it is still running: `single` ignores the new
 * start, `restart` stops the running one first, `queued` runs it afterwards, `parallel` runs
 * both. As in Home Assistant, `single` is the default.
 */
export const RunMode = z.enum(['single', 'restart', 'queued', 'parallel']);
export type RunMode = z.infer<typeof RunMode>;

const routineBase = {
  notes: Notes,
  /** `false`: the browser editor opens the file as YAML only, and never rewrites it. */
  editor: z.boolean().optional(),
  id: Id.optional(),
  /** Its name in panels and logs. Defaults to the id. */
  alias: z.string().min(1).max(200).optional(),
  description: z.string().optional(),
  mode: RunMode.optional(),
  /** How many runs `queued` or `parallel` allow at once (default 10). */
  max: z.number().int().min(1).max(100).optional(),
  /** The room it belongs to, for the building overview and lists. Organisation only. */
  room: RoomRef.optional(),
};

export const AutomationConfig = z.strictObject({
  ...routineBase,
  /** Enabled when first loaded (default true); after that the server remembers. */
  initial_state: z.boolean().optional(),
  triggers: oneOrMany(Trigger),
  conditions: Conditions.optional(),
  actions: Actions,
});
export type AutomationConfig = z.infer<typeof AutomationConfig>;

export const ScriptConfig = z.strictObject({
  ...routineBase,
  icon: z.string().optional(),
  sequence: Actions,
});
export type ScriptConfig = z.infer<typeof ScriptConfig>;

/**
 * Target states, entity by entity: `vip1: { mute: true, level: 0.75 }`. Each capability takes
 * its main value (`mute: true`, `power: on`, `source-select: in-2`) or its full state
 * (`mute: { muted: true }`).
 */
export const SceneConfig = z.strictObject({
  id: Id.optional(),
  name: z.string().min(1).max(200).optional(),
  icon: z.string().optional(),
  /** The room it belongs to, for the building overview and lists. */
  room: RoomRef.optional(),
  entities: z.record(Ref, z.record(z.string(), z.unknown())),
});
export type SceneConfig = z.infer<typeof SceneConfig>;

/** One thing to do on a checklist. */
export const ChecklistItem = z.strictObject({
  notes: Notes,
  /** Names its tick: renaming an item starts it unticked. */
  id: Id.max(100),
  title: z.string().min(1).max(200),
  /** The help topic that shows how, e.g. `equipment/batteries#handhelds`. */
  help: z.string().min(1).max(200).optional(),
  /** Ticks itself off when this turns true. */
  until: Template.optional(),
  /** The list is complete without it. */
  optional: z.boolean().optional(),
});
export type ChecklistItem = z.infer<typeof ChecklistItem>;

/** A list people tick off, e.g. between services. Each tick is kept on the server. */
export const ChecklistConfig = z.strictObject({
  notes: Notes,
  /** `false`: the browser editor never rewrites it. */
  editor: z.boolean().optional(),
  id: Id.optional(),
  /** Its name in panels. Defaults to the id. */
  alias: z.string().min(1).max(200).optional(),
  description: z.string().optional(),
  icon: z.string().optional(),
  /** The room it belongs to: the building overview shows its progress there. */
  room: RoomRef.optional(),
  sections: z
    .array(
      z.strictObject({
        notes: Notes,
        title: z.string().min(1).max(200).optional(),
        items: z.array(ChecklistItem).min(1).max(200),
      }),
    )
    .min(1)
    .max(50),
});
export type ChecklistConfig = z.infer<typeof ChecklistConfig>;

export const ServiceLockFile = z.strictObject({
  /** Adopted panels (by name or id) the service lock applies to, or `all` (the default). */
  panels: z.union([z.literal('all'), z.array(z.string().min(1))]).optional(),
  /**
   * Rooms (by id) whose panels it applies to: the panels with that home room (Admin › Panels).
   * With `panels` too, a panel either names is held; without `panels`, only these rooms'.
   */
  rooms: z.array(RoomRef).optional(),
  /**
   * Entities locked panels may still control. Entities a dashboard's emergency button uses
   * are always allowed.
   */
  allow: z.array(Ref).optional(),
});
export type ServiceLockFile = z.infer<typeof ServiceLockFile>;
