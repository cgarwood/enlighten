/**
 * The dashboard config format: what admins write in YAML. Keys are snake_case so the files
 * read naturally. See docs/dashboards.md for the reference.
 *
 * Files under the dashboards folder:
 *
 * - `<dashboard>/dashboard.yaml`: one dashboard ({@link DashboardFile})
 * - `themes/<theme>.yaml` (+ optional CSS): a named theme ({@link ThemeFile})
 * - `templates/<template>.yaml`: a parameterised widget ({@link TemplateFile})
 * - `entities.yaml`: entity aliases shared by every dashboard
 *
 * `!include path` pulls in another YAML file anywhere, which is how pages are shared.
 */
import { z } from 'zod';

export const BREAKPOINTS = ['phone', 'tablet', 'desktop'] as const;
export type Breakpoint = (typeof BREAKPOINTS)[number];

const Id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'use lowercase letters, digits, - and _ (e.g. "front-of-house")');

const Ref = z.string().min(1);

export type PerBreakpoint<T> =
  T | { phone?: T | undefined; tablet?: T | undefined; desktop?: T | undefined };

/** A value that can differ per screen size: `4`, or `{ phone: 2, tablet: 4 }`. */
export function perBreakpoint<T extends z.ZodType>(inner: T) {
  return z.union([
    inner,
    z.strictObject({
      phone: inner.optional(),
      tablet: inner.optional(),
      desktop: inner.optional(),
    }),
  ]);
}

// ---------- Dynamic values ----------

/**
 * A value chosen by an entity's state:
 * `{ entity: vip1, value: mute.muted, map: { true: $danger, default: $surface } }`.
 * `entity` defaults to the widget's entity (or a slot name); `value` to the entity's primary
 * value. Keys are matched as text; `default` is used when nothing matches.
 */
export const StateMap = z.strictObject({
  entity: Ref.optional(),
  value: z.string().optional(),
  map: z.record(z.string(), z.unknown()),
});
export type StateMap = z.infer<typeof StateMap>;

/** Text, a colour, an icon name, a CSS value: static, a template string or a state map. */
export const DynamicString = z.union([z.string(), z.number(), StateMap]);
export type DynamicString = z.infer<typeof DynamicString>;

/** A comparison against one entity: exactly one of state / not / above / below / in. */
export const EntityCondition = z.strictObject({
  entity: Ref,
  value: z.string().optional(),
  state: z.unknown().optional(),
  not: z.unknown().optional(),
  above: z.number().optional(),
  below: z.number().optional(),
  in: z.array(z.unknown()).optional(),
});
export type EntityCondition = z.infer<typeof EntityCondition>;

export interface ConditionGroup {
  match?: 'all' | 'any' | undefined;
  conditions: Condition[];
}
export type Condition = EntityCondition | ConditionGroup | string;

export const Condition: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.string(),
    EntityCondition,
    z.strictObject({
      match: z.enum(['all', 'any']).optional(),
      conditions: z.array(Condition).min(1),
    }),
  ]),
);

/** True/false: a boolean, a template, a condition or a state map. */
export const DynamicBoolean = z.union([z.boolean(), StateMap, Condition]);
export type DynamicBoolean = z.infer<typeof DynamicBoolean>;

// ---------- Actions ----------

export const Action = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('call'),
    /** Defaults to the widget's entity. */
    entity: Ref.optional(),
    /** `capability.action`, e.g. `mute.set`, `trigger.fire`, `source-select.select`. */
    call: z.string().regex(/^[a-z-]+\.[a-zA-Z]+$/, 'write it as capability.action, e.g. mute.set'),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
  z.strictObject({ action: z.literal('navigate'), page: Id }),
  z.strictObject({ action: z.literal('none') }),
]);
export type Action = z.infer<typeof Action>;

// ---------- Layout ----------

/** `[column, row, width, height]`, 1-based, in grid cells. */
export const Cell = z.tuple([
  z.number().int().min(1),
  z.number().int().min(1),
  z.number().int().min(1),
  z.number().int().min(1),
]);
export type Cell = z.infer<typeof Cell>;

/** A placement per screen size; `false` hides the widget at that size. */
export const At = perBreakpoint(z.union([Cell, z.literal(false)]));
export type At = z.infer<typeof At>;

/** `[width, height]` in cells, used when a widget has no `at` for the current size. */
export const Size = z.tuple([z.number().int().min(1), z.number().int().min(1)]);

export const Tokens = z.record(
  z.string().regex(/^[a-z][a-z0-9-]*$/, 'token names are lowercase, e.g. surface-2'),
  z.union([z.string(), z.number()]),
);
export type Tokens = z.infer<typeof Tokens>;

/** Per-widget-type defaults, keyed by type or `*` for every widget. */
export const Defaults = z.record(z.string(), z.record(z.string(), z.unknown()));
export type Defaults = z.infer<typeof Defaults>;

// ---------- Widgets ----------

/** Keys every widget accepts. Each widget type adds its own (see widgets.ts). */
export const widgetBase = {
  type: z.string(),
  /** Stable id, for linking and for the editor. Generated when absent. */
  id: Id.optional(),
  /** The entity every slot uses unless `bind` names another. */
  entity: Ref.optional(),
  /** Per-slot entities, e.g. `{ level: dlive-sim/ip-1, battery: rf1-battery }`. */
  bind: z.record(z.string(), Ref).optional(),
  title: DynamicString.optional(),
  subtitle: DynamicString.optional(),
  icon: DynamicString.optional(),
  /** The widget's accent colour (`--c`), e.g. `$c-audio` or `#38bdf8`. */
  color: DynamicString.optional(),
  background: DynamicString.optional(),
  /** Inline CSS; each value may be dynamic. */
  style: z.record(z.string(), DynamicString).optional(),
  class: DynamicString.optional(),
  tokens: Tokens.optional(),
  visibility: DynamicBoolean.optional(),
  disabled: DynamicBoolean.optional(),
  /** `readonly`: the control stops responding while the room is in service lock. */
  lock: z.enum(['readonly', 'normal']).optional(),
  /** Ask before acting. `true` or the question to show. */
  confirm: z.union([z.boolean(), z.string()]).optional(),
  tap: z.union([Action, z.array(Action)]).optional(),
  at: At.optional(),
  size: Size.optional(),
};

/** A widget as written; its type-specific keys are checked against the widget registry. */
export type WidgetConfig = {
  type: string;
  id?: string;
  entity?: string;
  bind?: Record<string, string>;
  title?: DynamicString;
  subtitle?: DynamicString;
  icon?: DynamicString;
  color?: DynamicString;
  background?: DynamicString;
  style?: Record<string, DynamicString>;
  class?: DynamicString;
  tokens?: Tokens;
  visibility?: DynamicBoolean;
  disabled?: DynamicBoolean;
  lock?: 'readonly' | 'normal';
  confirm?: boolean | string;
  tap?: Action | Action[];
  at?: At;
  size?: [number, number];
  [key: string]: unknown;
};

// ---------- Pages, shell, dashboard ----------

export const Page = z.strictObject({
  id: Id,
  title: z.string().min(1),
  icon: z.string().optional(),
  /** Accent for the page's rail button and title. */
  color: z.string().optional(),
  /** Show in the navigation rail. Hidden pages can still be reached by a navigate action. */
  nav: z.boolean().optional(),
  columns: perBreakpoint(z.number().int().min(1).max(48)).optional(),
  /** A number divides the page height evenly; `auto` sizes rows by content and scrolls. */
  rows: perBreakpoint(z.union([z.number().int().min(1).max(48), z.literal('auto')])).optional(),
  gap: z.number().min(0).optional(),
  tokens: Tokens.optional(),
  defaults: Defaults.optional(),
  visibility: DynamicBoolean.optional(),
  widgets: z.array(z.record(z.string(), z.unknown())),
});
export type PageConfig = Omit<z.infer<typeof Page>, 'widgets'> & { widgets: WidgetConfig[] };

export const Shell = z.strictObject({
  /** Where page navigation goes. */
  nav: perBreakpoint(z.enum(['rail', 'bottom', 'none'])).optional(),
  title_bar: z.boolean().optional(),
  clock: z.boolean().optional(),
  /** Image shown at the top of the rail. */
  logo: z.string().optional(),
});
export type ShellConfig = z.infer<typeof Shell>;

export const Access = z.strictObject({
  /** Adopted panels (by name or id) that show this dashboard, or `all`. */
  panels: z.union([z.literal('all'), z.array(z.string())]).optional(),
  /** Technicians (by username) who may open it, or `all`. Admins always can. */
  technicians: z.union([z.literal('all'), z.array(z.string())]).optional(),
});

export const DashboardFile = z.strictObject({
  title: z.string().min(1),
  icon: z.string().optional(),
  theme: Id.optional(),
  tokens: Tokens.optional(),
  /** Widths in CSS px where `phone` ends and `desktop` begins. */
  breakpoints: z.strictObject({ phone: z.number().int(), desktop: z.number().int() }).optional(),
  shell: Shell.optional(),
  defaults: Defaults.optional(),
  /** Aliases for this dashboard only; they override `entities.yaml`. */
  entities: z.record(z.string(), Ref).optional(),
  access: Access.optional(),
  /** The page to open first; defaults to the first page. */
  home: Id.optional(),
  pages: z.array(z.unknown()).min(1),
});
export type DashboardFile = z.infer<typeof DashboardFile>;

export const ThemeFile = z.strictObject({
  title: z.string().optional(),
  /** Another theme whose tokens, CSS and defaults this one builds on. */
  extends: Id.optional(),
  color_scheme: z.enum(['dark', 'light']).optional(),
  tokens: Tokens.optional(),
  /** Stylesheets next to the theme file, loaded after the built-in styles. */
  css: z.union([z.string(), z.array(z.string())]).optional(),
  /** Font stylesheets to load, e.g. a Google Fonts URL. */
  fonts: z.array(z.string()).optional(),
  defaults: Defaults.optional(),
});
export type ThemeFile = z.infer<typeof ThemeFile>;

export const TemplateParam = z.strictObject({
  description: z.string().optional(),
  required: z.boolean().optional(),
  default: z.unknown().optional(),
});

/**
 * A parameterised widget. Use it in a widget list as
 * `{ use: mic-strip, with: { input: vip1 }, at: [1, 1, 2, 6] }`; `${name}` anywhere in the
 * template is replaced by the parameter, and the other keys override the template's.
 */
export const TemplateFile = z.strictObject({
  description: z.string().optional(),
  params: z.record(z.string(), TemplateParam).optional(),
  widget: z.record(z.string(), z.unknown()),
});
export type TemplateFile = z.infer<typeof TemplateFile>;

export const EntitiesFile = z.record(z.string(), Ref);
