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
 * - `help/**.md`: help topics, Markdown with front matter ({@link HelpFrontMatter}); files and
 *   folders whose names start with `_` are sections other topics `!include`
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
  /** Show the standby screen. */
  z.strictObject({ action: z.literal('standby') }),
  /** Lock the panel until someone enters the PIN. */
  z.strictObject({ action: z.literal('lock') }),
  /** Open help, at `topic` or the current page's topic. */
  z.strictObject({ action: z.literal('help'), topic: z.string().min(1).optional() }),
  /** Open the building overview, or one room's page of it (a room's id). */
  z.strictObject({
    action: z.literal('overview'),
    room: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]*$/, 'a room id such as kids-room')
      .optional(),
  }),
  z.strictObject({ action: z.literal('none') }),
]);
export type Action = z.infer<typeof Action>;

export const Actions = z.union([Action, z.array(Action)]);

// ---------- Durations ----------

/** A length of time: seconds as a number, or text such as `90s`, `10m`, `1h` or `500ms`. */
export const Duration = z.union([
  z.number().positive(),
  z.string().regex(/^\d+(\.\d+)?\s*(ms|s|m|h)$/, 'write a duration such as 30s, 10m or 1h'),
]);
export type Duration = z.infer<typeof Duration>;

const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const;

/** A duration in milliseconds; undefined stays undefined. */
export function durationMs(value: Duration | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number') return value * 1000;
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/.exec(value);
  return match ? Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS] : undefined;
}

/** One step of a preset: actions to run, then what to wait for before the next step. */
export const Step = z.strictObject({
  title: z.string().min(1),
  do: Actions.optional(),
  /** Wait until this is true. Without it the step waits for its commands to be confirmed. */
  until: Condition.optional(),
  /** Give up waiting after this long (default 30s), mark the step failed and go on. */
  timeout: Duration.optional(),
});
export type Step = z.infer<typeof Step>;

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

// ---------- Notes and editor ownership ----------

/**
 * Notes for whoever edits the config: why something is set up the way it is. The visual
 * editor shows them; panels never do. They take the place of YAML comments, which the editor
 * can't keep when it saves a file.
 */
export const Notes = z.string().optional();

/**
 * `editor: false` at the top of a file (or of the page, widget or theme it holds) keeps the
 * visual editor from saving it: the file is shown read-only, for people who write it by hand.
 */
export const EditorFlag = z.literal(false).optional();

/** Keys only the editor reads, removed before panels get a dashboard. */
export const EDITOR_KEYS = ['notes', 'editor'] as const;

// ---------- Widgets ----------

/** Keys every widget accepts. Each widget type adds its own (see widgets.ts). */
export const widgetBase = {
  type: z.string(),
  notes: Notes,
  editor: EditorFlag,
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
  tap: Actions.optional(),
  at: At.optional(),
  size: Size.optional(),
};

/** A widget as written; its type-specific keys are checked against the widget registry. */
export type WidgetConfig = {
  type: string;
  notes?: string | undefined;
  editor?: false | undefined;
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
  notes: Notes,
  editor: EditorFlag,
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
  /** The help topic Help opens at on this page; see {@link HelpConfig}. */
  help: z.string().min(1).optional(),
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

/** A button on the standby screen or in the rail. */
const ShellButton = z.strictObject({
  title: DynamicString,
  icon: DynamicString.optional(),
  /** An icon after the title, e.g. `right`. */
  icon_end: DynamicString.optional(),
  color: DynamicString.optional(),
  confirm: z.union([z.boolean(), z.string()]).optional(),
  visibility: DynamicBoolean.optional(),
  tap: Actions.optional(),
});
export type ShellButton = z.infer<typeof ShellButton>;

/**
 * The standby screen: clock, room name and status on the left, widgets (house lights,
 * presets) on the right. It opens when `when` turns true, after `idle`, from the rail's
 * standby button or a `standby` action, and closes when someone goes to a page.
 */
export const Standby = z.strictObject({
  notes: Notes,
  /** Open standby when this turns true (and on load while it is), e.g. "everything is off". */
  when: DynamicBoolean.optional(),
  /** Open standby after this long untouched; only while `when` is true, if it is given. */
  idle: Duration.optional(),
  /** Defaults to the shell's logo. */
  logo: z.string().optional(),
  /** First line beside the logo; defaults to the site's name. */
  name: DynamicString.optional(),
  /** Second line; defaults to the room's name. */
  room: DynamicString.optional(),
  /** The line under the date: `text` with a dot coloured by `severity` (off/ok/warning/error). */
  status: z
    .strictObject({ text: DynamicString.optional(), severity: DynamicString.optional() })
    .optional(),
  /** Buttons beside the status. Default: "Advanced controls", which opens the home page. */
  links: z.array(ShellButton).optional(),
  /** The rail button that opens standby (after running its `tap`), or `false`. */
  button: z.union([z.literal(false), ShellButton]).optional(),
  /** Width of the widget column in px (default 540). */
  width: z.number().int().min(200).max(1600).optional(),
  columns: perBreakpoint(z.number().int().min(1).max(48)).optional(),
  rows: perBreakpoint(z.union([z.number().int().min(1).max(48), z.literal('auto')])).optional(),
  gap: z.number().min(0).optional(),
  tokens: Tokens.optional(),
  defaults: Defaults.optional(),
  widgets: z.array(z.record(z.string(), z.unknown())).optional(),
});
export type StandbyConfig = Omit<z.infer<typeof Standby>, 'widgets'> & {
  widgets: WidgetConfig[];
};

/**
 * The lock screen. The panel locks while `when` is true (the booth flips an entity), from the
 * rail's Lock button or a `lock` action, or after `idle`. The PIN unlocks it; a lock from
 * `when` stays open until the entity turns false and back.
 */
export const Lock = z.strictObject({
  notes: Notes,
  /** 4–8 digits, in quotes. Checked by the server; panels never receive it. No PIN: only `when` turning false unlocks. */
  pin: z
    .union([
      z.string().regex(/^\d{4,8}$/, 'a PIN is 4 to 8 digits, in quotes'),
      z.number().int().min(1000).max(99_999_999),
    ])
    .optional(),
  when: DynamicBoolean.optional(),
  idle: Duration.optional(),
  /** Show Lock in the rail (default true). */
  button: z.boolean().optional(),
  title: DynamicString.optional(),
  /** `{time}` is replaced by when the panel locked. */
  message: DynamicString.optional(),
  /** Under "Unlock" on the keypad. */
  hint: DynamicString.optional(),
  /** A pill under the message, e.g. "Sunday service is live"; hidden when its text is empty. */
  status: z.strictObject({ text: DynamicString, visibility: DynamicBoolean.optional() }).optional(),
  /** A press-and-hold button that works while locked, e.g. house lights to full. */
  emergency: z
    .strictObject({
      title: z.string().min(1),
      subtitle: z.string().optional(),
      icon: z.string().optional(),
      /** How long to hold (default 2s). */
      hold: Duration.optional(),
      /** Shown for a few seconds after it worked. */
      done: z.string().optional(),
      /** What to do instead when it didn't, e.g. "Use the wall switch by the side door". */
      failed: z.string().optional(),
      tap: Actions,
    })
    .optional(),
  tokens: Tokens.optional(),
});
export type LockConfig = z.infer<typeof Lock>;

/**
 * Which help topics a dashboard offers. `topics` lists topic ids (`help/main/power.md` is
 * `main/power`) or patterns: `*` matches within one folder, `**` across folders. The sidebar
 * follows the list's order; a pattern's matches are sorted by their `order`, then title.
 * Default: every topic. `false`: no help.
 */
export const HelpConfig = z.union([
  z.literal(false),
  z.strictObject({
    topics: z.array(z.string().min(1)).optional(),
    /** The sidebar heading (default "Help"). */
    title: z.string().min(1).optional(),
    /** The ? button in the title bar (default true). */
    button: z.boolean().optional(),
  }),
]);
export type HelpConfig = z.infer<typeof HelpConfig>;

/**
 * The front matter of a help topic (`help/<topic>.md`), between `---` lines at the top:
 *
 * ```markdown
 * ---
 * title: Microphones and sound
 * category: Using the room
 * order: 20
 * pages: [audio]
 * ---
 * ```
 */
export const HelpFrontMatter = z.strictObject({
  /** Shown in the topic list. Default: the topic's first `#` heading, else its file name. */
  title: z.string().min(1).optional(),
  /** Topics with the same category are listed together under it. */
  category: z.string().min(1).optional(),
  /** Sorts topics a pattern matched; lower first, topics without an order last. */
  order: z.number().optional(),
  /** Page ids where Help opens at this topic, unless the page names its own. */
  pages: z.array(Id).optional(),
  /** Its icon, when it opens as a step's guide. */
  icon: z.string().min(1).optional(),
  /** As a step's guide, show each `##` section on a tab of its own. */
  tabs: z.boolean().optional(),
});
export type HelpFrontMatter = z.infer<typeof HelpFrontMatter>;

export const Access = z.strictObject({
  /** Adopted panels (by name or id) that show this dashboard, or `all`. */
  panels: z.union([z.literal('all'), z.array(z.string())]).optional(),
  /** Technicians (by username) who may open it, or `all`. Admins always can. */
  technicians: z.union([z.literal('all'), z.array(z.string())]).optional(),
});

export const DashboardFile = z.strictObject({
  notes: Notes,
  editor: EditorFlag,
  title: z.string().min(1),
  icon: z.string().optional(),
  /** The room it is for (a room's id, Admin › Rooms): for lists, not a limit. */
  room: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]*$/, 'a room id such as kids-room')
    .optional(),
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
  standby: Standby.optional(),
  lock: Lock.optional(),
  help: HelpConfig.optional(),
  pages: z.array(z.unknown()).min(1),
});
export type DashboardFile = z.infer<typeof DashboardFile>;

export const ThemeFile = z.strictObject({
  notes: Notes,
  editor: EditorFlag,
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
  notes: Notes,
  editor: EditorFlag,
  description: z.string().optional(),
  params: z.record(z.string(), TemplateParam).optional(),
  widget: z.record(z.string(), z.unknown()),
});
export type TemplateFile = z.infer<typeof TemplateFile>;

export const EntitiesFile = z.record(z.string(), Ref);
