/**
 * Turns loaded dashboard files into what panels render: templates expanded, defaults applied,
 * every widget checked against its type, entity references and expressions checked.
 *
 * It does no I/O. The server loads the YAML and passes a {@link SourceMap} so problems are
 * reported with the file and line they came from.
 */
import type { z } from 'zod';
import type { EntityId } from '../ids.ts';
import { checkTemplate, expressionRefs, isTemplate } from './expressions.ts';
import { resolveRef, type RefTable } from './refs.ts';
import {
  DashboardFile,
  EntitiesFile,
  Page,
  TemplateFile,
  ThemeFile,
  type Action,
  type HelpConfig,
  type Breakpoint,
  type Defaults,
  type LockConfig,
  type PageConfig,
  type PerBreakpoint,
  type ShellConfig,
  type StandbyConfig,
  type Tokens,
  type WidgetConfig,
} from './schema.ts';
import { WIDGETS, isWidgetType, widgetSchema, WIDGET_TYPES, type WidgetSpec } from './widgets.ts';

// ---------- Inputs ----------

export interface Loaded {
  value: unknown;
  /** Path relative to the dashboards folder, with forward slashes. */
  file: string;
}

export interface DashboardSources {
  dashboards: Record<string, Loaded>;
  themes: Record<string, Loaded>;
  templates: Record<string, Loaded>;
  entities?: Loaded | undefined;
  /** Help topics by id, already rendered (the server reads the Markdown). */
  help?: Record<string, HelpTopic> | undefined;
}

/** A help topic as the server read it from `help/<id>.md`. */
export interface HelpTopic {
  /** The path under `help/` without `.md`, e.g. `main/power`. */
  id: string;
  title: string;
  category?: string | undefined;
  order?: number | undefined;
  /** Page ids where Help opens at this topic. */
  pages: string[];
  /** The topic rendered to HTML. Links to other topics carry `data-topic="<id>"`. */
  html: string;
  icon?: string | undefined;
  /** Each `##` section on its own, for a topic with `tabs: true`. */
  tabs?: HelpTab[] | undefined;
  file: string;
}

export interface HelpTab {
  /** The slug of its heading: `equipment/sound#turn-on` opens at "Turn on". */
  id: string;
  title: string;
  html: string;
}

/** A help topic shown on its own, as the guide of a step someone does by hand. */
export type HelpGuide = Pick<HelpTopic, 'id' | 'title' | 'icon' | 'html' | 'tabs'>;

export interface SourceLocation {
  file: string;
  line?: number | undefined;
}

/** Where loaded values came from. Values the resolver copies keep their original's location. */
export interface SourceMap {
  locate(node: object, key?: string | number): SourceLocation | undefined;
  link(copy: object, original: object): void;
}

const noSourceMap: SourceMap = { locate: () => undefined, link: () => {} };

export interface ResolveContext {
  site: string;
  room: string;
  /** Device id or label slug → device id. */
  devices: Record<string, string>;
  /** Built-in aliases (`service-lock`, `script.room_on`…); `entities.yaml` overrides them. */
  aliases?: Record<string, string>;
  sources?: SourceMap;
  /** The rooms a dashboard's `room:` may name (Admin › Rooms). Unchecked without it. */
  rooms?: { id: string; name: string }[];
}

// ---------- Outputs ----------

export interface Issue {
  severity: 'error' | 'warning';
  message: string;
  file?: string | undefined;
  line?: number | undefined;
  /** Where in the config, e.g. `pages[1].widgets[3].bind.level`. */
  path?: string | undefined;
  dashboard?: string | undefined;
}

export interface ResolvedTheme {
  id: string;
  colorScheme: 'dark' | 'light';
  tokens: Tokens;
  /** Stylesheets, as paths relative to the dashboards folder, base theme first. */
  css: string[];
  fonts: string[];
}

export interface ResolvedPage extends PageConfig {
  nav: boolean;
}

/**
 * The lock screen as panels get it. `pin` is only on the server's copy: the server strips it
 * (see {@link publicDashboard}) and checks PINs itself.
 */
export type ResolvedLock = Omit<LockConfig, 'pin'> & {
  pin?: string | undefined;
  /** Digits in the PIN, so the keypad knows when to check; null without a PIN. */
  pin_length: number | null;
};

export type ResolvedHelpTopic = Omit<HelpTopic, 'file' | 'order' | 'icon' | 'tabs'>;

export interface ResolvedHelp {
  title: string;
  button: boolean;
  /** In sidebar order; topics of one category are next to each other. */
  topics: ResolvedHelpTopic[];
}

export interface ResolvedDashboard {
  id: string;
  title: string;
  icon?: string | undefined;
  /** The room it is for, with its name, when `room:` names one. Organisation only. */
  room?: { id: string; name: string } | undefined;
  theme: ResolvedTheme;
  tokens: Tokens;
  breakpoints: { phone: number; desktop: number };
  shell: Required<Pick<ShellConfig, 'title_bar' | 'clock'>> & ShellConfig;
  home: string;
  standby?: StandbyConfig | undefined;
  lock?: ResolvedLock | undefined;
  help?: ResolvedHelp | undefined;
  access: { panels: 'all' | string[]; technicians: 'all' | string[] };
  pages: ResolvedPage[];
  refs: RefTable;
  /** Every entity the dashboard names, for subscribing. */
  entities: EntityId[];
}

export interface ResolveResult {
  dashboards: ResolvedDashboard[];
  issues: Issue[];
}

export const DEFAULT_BREAKPOINTS = { phone: 700, desktop: 1400 };
const MAX_TEMPLATE_DEPTH = 8;

type CheckRef = (
  ref: string,
  node: object,
  key: string | number,
  path: (string | number)[],
) => void;

// ---------- Helpers ----------

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Keys merged one level deep when defaults or overrides meet; every other key is replaced. */
const MERGED_KEYS = new Set(['style', 'tokens', 'bind']);

function mergeWidget(
  base: Record<string, unknown>,
  over: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const previous = result[key];
    result[key] =
      MERGED_KEYS.has(key) && isPlainObject(previous) && isPlainObject(value)
        ? { ...previous, ...value }
        : value;
  }
  return result;
}

function formatPath(path: (string | number)[]): string {
  return path
    .map((part, i) => (typeof part === 'number' ? `[${part}]` : i === 0 ? part : `.${part}`))
    .join('');
}

// ---------- The resolver ----------

class Resolver {
  readonly issues: Issue[] = [];
  readonly #sources: SourceMap;
  readonly #templates = new Map<string, z.infer<typeof TemplateFile>>();
  readonly #themes = new Map<string, { file: string; theme: z.infer<typeof ThemeFile> }>();
  #aliases: Record<string, string> = {};
  #dashboard: string | undefined;
  /** The help topics of the dashboard being resolved, to check references to them. */
  #helpIds = new Set<string>();

  readonly sources: DashboardSources;
  readonly context: ResolveContext;

  constructor(sources: DashboardSources, context: ResolveContext) {
    this.sources = sources;
    this.context = context;
    this.#sources = context.sources ?? noSourceMap;
  }

  issue(
    severity: Issue['severity'],
    message: string,
    at?: { node?: object | undefined; key?: string | number; path?: (string | number)[] },
    fallbackFile?: string,
  ) {
    const location = at?.node ? this.#sources.locate(at.node, at.key) : undefined;
    this.issues.push({
      severity,
      message,
      file: location?.file ?? fallbackFile,
      line: location?.line,
      path: at?.path ? formatPath(at.path) : undefined,
      dashboard: this.#dashboard,
    });
  }

  /** Report a Zod error against the value it was raised on, one issue per problem. */
  zodIssues(error: z.ZodError, root: unknown, basePath: (string | number)[], file?: string) {
    for (const problem of error.issues) {
      // Find the deepest object on the path, so the line is as close as possible.
      let node: unknown = root;
      let parent: object | undefined =
        isPlainObject(root) || Array.isArray(root) ? root : undefined;
      let key: string | number | undefined;
      for (const part of problem.path) {
        if (!(isPlainObject(node) || Array.isArray(node))) break;
        parent = node;
        key = part as string | number;
        node = (node as Record<string | number, unknown>)[part as string | number];
      }
      let message = problem.message;
      if (problem.code === 'unrecognized_keys') {
        message = `Unknown key${problem.keys.length > 1 ? 's' : ''} ${problem.keys.map((k) => `"${k}"`).join(', ')}`;
      }
      this.issue(
        'error',
        message,
        {
          node: parent,
          ...(key !== undefined ? { key } : {}),
          path: [...basePath, ...(problem.path as (string | number)[])],
        },
        file,
      );
    }
  }

  loadShared() {
    const { entities, templates, themes } = this.sources;
    if (entities) {
      const parsed = EntitiesFile.safeParse(entities.value ?? {});
      if (parsed.success) this.#aliases = parsed.data;
      else this.zodIssues(parsed.error, entities.value, [], entities.file);
    }
    for (const [id, loaded] of Object.entries(templates)) {
      const parsed = TemplateFile.safeParse(loaded.value);
      if (parsed.success) this.#templates.set(id, parsed.data);
      else this.zodIssues(parsed.error, loaded.value, [], loaded.file);
    }
    for (const [id, loaded] of Object.entries(themes)) {
      const parsed = ThemeFile.safeParse(loaded.value ?? {});
      if (parsed.success) this.#themes.set(id, { file: loaded.file, theme: parsed.data });
      else this.zodIssues(parsed.error, loaded.value, [], loaded.file);
    }
  }

  theme(id: string, file: string, chain: string[] = []): ResolvedTheme & { defaults: Defaults } {
    const empty = {
      id,
      colorScheme: 'dark' as const,
      tokens: {},
      css: [],
      fonts: [],
      defaults: {},
    };
    const entry = this.#themes.get(id);
    if (!entry) {
      if (chain.length > 0 || id !== 'default') {
        this.issue('error', `No theme "${id}" (looked for themes/${id}.yaml)`, undefined, file);
      }
      return empty;
    }
    if (chain.includes(id)) {
      this.issue('error', `Theme loop: ${[...chain, id].join(' → ')}`, undefined, entry.file);
      return empty;
    }
    const { theme } = entry;
    const base = theme.extends ? this.theme(theme.extends, entry.file, [...chain, id]) : undefined;
    const dir = entry.file.includes('/')
      ? entry.file.slice(0, entry.file.lastIndexOf('/') + 1)
      : '';
    const css = theme.css === undefined ? [] : Array.isArray(theme.css) ? theme.css : [theme.css];
    const defaults: Defaults = { ...base?.defaults };
    for (const [type, values] of Object.entries(theme.defaults ?? {})) {
      defaults[type] = { ...defaults[type], ...values };
    }
    return {
      id,
      colorScheme: theme.color_scheme ?? base?.colorScheme ?? 'dark',
      tokens: { ...base?.tokens, ...theme.tokens },
      css: [...(base?.css ?? []), ...css.map((name) => dir + name)],
      fonts: [...(base?.fonts ?? []), ...(theme.fonts ?? [])],
      defaults,
    };
  }

  dashboard(id: string, loaded: Loaded): ResolvedDashboard | undefined {
    this.#dashboard = id;
    const parsed = DashboardFile.safeParse(loaded.value);
    if (!parsed.success) {
      this.zodIssues(parsed.error, loaded.value, [], loaded.file);
      return undefined;
    }
    const config = parsed.data;
    const theme = this.theme(config.theme ?? 'default', loaded.file);
    const refs: RefTable = {
      site: this.context.site,
      room: this.context.room,
      aliases: { ...this.context.aliases, ...this.#aliases, ...config.entities },
      devices: this.context.devices,
    };
    const help = this.help(config.help, loaded);
    this.#helpIds = new Set(help?.topics.map((t) => t.id));
    const entities = new Set<EntityId>();
    const checkRef: CheckRef = (ref, node, key, path) => {
      const result = resolveRef(ref, refs);
      if (result.ok) entities.add(result.id);
      else this.issue('warning', result.error, { node, key, path });
    };

    const pages: ResolvedPage[] = [];
    const pageIds = new Set<string>();
    config.pages.forEach((raw, index) => {
      const path = ['pages', index];
      const page = Page.safeParse(raw);
      if (!page.success) {
        this.zodIssues(page.error, raw, path, loaded.file);
        return;
      }
      if (pageIds.has(page.data.id)) {
        this.issue('error', `Two pages have the id "${page.data.id}"`, {
          node: raw as object,
          key: 'id',
          path,
        });
        return;
      }
      pageIds.add(page.data.id);
      if (page.data.help !== undefined) {
        this.checkHelpTopic(page.data.help, raw as object, 'help', [...path, 'help']);
      }
      const layers = [theme.defaults, config.defaults ?? {}, page.data.defaults ?? {}];
      const { widgets: _w, ...pageOwn } = page.data;
      this.checkValues(pageOwn, path, checkRef);
      // Zod returns copies; walk the loaded widgets so their source locations are known.
      const rawWidgets = (raw as { widgets: Record<string, unknown>[] }).widgets;
      const widgets = this.widgets(
        rawWidgets,
        layers,
        [...path, 'widgets'],
        page.data.id,
        checkRef,
      );
      const { notes: _n, editor: _e, ...pageConfig } = page.data;
      const resolved: ResolvedPage = { ...pageConfig, nav: page.data.nav ?? true, widgets };
      this.#sources.link(resolved, raw as object);
      pages.push(resolved);
    });

    for (const [name, ref] of Object.entries(config.entities ?? {})) {
      checkRef(ref, config.entities!, name, ['entities', name]);
    }
    const home = config.home ?? pages[0]?.id ?? '';
    if (config.home && !pageIds.has(config.home)) {
      this.issue('error', `home: no page "${config.home}"`, {
        node: loaded.value as object,
        key: 'home',
        path: ['home'],
      });
    }
    if (pages.length === 0) return undefined;

    let standby: StandbyConfig | undefined;
    if (config.standby) {
      const raw = (loaded.value as { standby: Record<string, unknown> }).standby;
      const { widgets: _w, notes: _n, ...own } = config.standby;
      // Check the loaded values, not Zod's copies, so problems keep their line numbers.
      const { widgets: _rw, ...rawOwn } = raw;
      this.checkValues(rawOwn, ['standby'], checkRef);
      const widgets = this.widgets(
        (raw.widgets as Record<string, unknown>[] | undefined) ?? [],
        [theme.defaults, config.defaults ?? {}, config.standby.defaults ?? {}],
        ['standby', 'widgets'],
        'standby',
        checkRef,
      );
      standby = { ...own, widgets };
    }

    let lock: ResolvedLock | undefined;
    if (config.lock) {
      const { pin, notes: _n, ...own } = config.lock;
      const { pin: _rp, ...rawOwn } = (loaded.value as { lock: Record<string, unknown> }).lock;
      this.checkValues(rawOwn, ['lock'], checkRef);
      if (pin === undefined && own.when === undefined) {
        this.issue('warning', 'lock: without a pin or `when`, nothing can unlock the panel', {
          node: loaded.value as object,
          key: 'lock',
          path: ['lock'],
        });
      }
      const digits = pin === undefined ? undefined : String(pin);
      lock = { ...own, pin: digits, pin_length: digits?.length ?? null };
    }

    let room: { id: string; name: string } | undefined;
    if (config.room !== undefined) {
      const found = this.context.rooms?.find((r) => r.id === config.room);
      if (found) room = { id: found.id, name: found.name };
      else if (this.context.rooms) {
        this.issue('warning', `room: no room "${config.room}" (see Admin › Rooms)`, {
          node: loaded.value as object,
          key: 'room',
          path: ['room'],
        });
      }
    }

    const { defaults: _defaults, ...themeOut } = theme;
    return {
      id,
      title: config.title,
      icon: config.icon,
      ...(room ? { room } : {}),
      theme: themeOut,
      tokens: config.tokens ?? {},
      breakpoints: config.breakpoints ?? DEFAULT_BREAKPOINTS,
      shell: { title_bar: true, clock: true, nav: 'rail', ...config.shell },
      home,
      standby,
      lock,
      help,
      access: {
        panels: config.access?.panels ?? 'all',
        technicians: config.access?.technicians ?? 'all',
      },
      pages,
      refs,
      entities: [...entities].sort(),
    };
  }

  /** The help topics a dashboard offers, in sidebar order. */
  help(config: HelpConfig | undefined, loaded: Loaded): ResolvedHelp | undefined {
    if (config === false) return undefined;
    const catalog = Object.values(this.sources.help ?? {});
    const patterns = config?.topics ?? ['**'];
    const { topics, unmatched } = selectHelpTopics(patterns, catalog);
    const list = (loaded.value as { help?: { topics?: unknown } }).help?.topics;
    // Only patterns someone wrote: an empty help folder isn't a problem.
    for (const index of config?.topics ? unmatched : []) {
      this.issue(
        'warning',
        `help: no topic matches "${patterns[index]}" (looked in help/)`,
        isPlainObject(list) || Array.isArray(list)
          ? { node: list, key: index, path: ['help', 'topics', index] }
          : undefined,
        loaded.file,
      );
    }
    if (topics.length === 0) return undefined;
    return {
      title: config?.title ?? 'Help',
      button: config?.button ?? true,
      topics: groupByCategory(topics).map(
        ({ file: _f, order: _o, icon: _i, tabs: _t, ...topic }) => topic,
      ),
    };
  }

  checkHelpTopic(topic: string, node: object, key: string, path: (string | number)[]) {
    if (!this.#helpIds.has(topic)) {
      this.issue('warning', `No help topic "${topic}" on this dashboard`, { node, key, path });
    }
  }

  /** Expand, default and check a list of widgets. Invalid widgets are left out. */
  widgets(
    list: Record<string, unknown>[],
    layers: Defaults[],
    path: (string | number)[],
    idPrefix: string,
    checkRef: CheckRef,
  ): WidgetConfig[] {
    const out: WidgetConfig[] = [];
    list.forEach((raw, index) => {
      const at = [...path, index];
      const expanded = this.expand(raw, at, 0);
      if (!expanded) return;
      const widget = this.applyDefaults(expanded, layers);
      this.#sources.link(widget, raw);
      const type = widget.type;
      if (typeof type !== 'string' || !isWidgetType(type)) {
        this.issue(
          'error',
          typeof type === 'string'
            ? `Unknown widget type "${type}". Known types: ${WIDGET_TYPES.join(', ')}`
            : 'Every widget needs a "type"',
          { node: raw, key: 'type', path: at },
        );
        return;
      }
      const parsed = widgetSchema(type).safeParse(widget);
      if (!parsed.success) {
        this.zodIssues(parsed.error, widget, at);
        return;
      }
      const result = { ...(parsed.data as WidgetConfig) };
      // Notes are for whoever edits the config, not for panels.
      delete result.notes;
      delete result.editor;
      result.id ??= `${idPrefix}-${index}`;
      const spec: WidgetSpec = WIDGETS[type];
      for (const slot of Object.keys(result.bind ?? {})) {
        if (!(slot in spec.slots)) {
          this.issue(
            'error',
            `"${type}" has no slot "${slot}". Its slots: ${Object.keys(spec.slots).join(', ') || 'none'}`,
            { node: widget.bind as object, key: slot, path: [...at, 'bind', slot] },
          );
        }
      }
      const { widgets: _children, ...own } = result;
      this.checkValues(own, at, checkRef);
      if (spec.container) {
        const groupLayers = [...layers, (widget.defaults as Defaults | undefined) ?? {}];
        result.widgets = this.widgets(
          (widget.widgets as Record<string, unknown>[] | undefined) ?? [],
          groupLayers,
          [...at, 'widgets'],
          result.id,
          checkRef,
        );
      }
      this.#sources.link(result, raw);
      out.push(result);
    });
    return out;
  }

  /** Replace a `use:` item with its template, recursively. */
  expand(
    raw: Record<string, unknown>,
    path: (string | number)[],
    depth: number,
  ): Record<string, unknown> | undefined {
    if (typeof raw.use !== 'string') return raw;
    if (depth >= MAX_TEMPLATE_DEPTH) {
      this.issue('error', 'Templates nest too deeply (is one using itself?)', {
        node: raw,
        key: 'use',
        path,
      });
      return undefined;
    }
    const template = this.#templates.get(raw.use);
    if (!template) {
      this.issue('error', `No template "${raw.use}" (looked for templates/${raw.use}.yaml)`, {
        node: raw,
        key: 'use',
        path,
      });
      return undefined;
    }
    const { use: _use, with: given, ...overrides } = raw;
    const args: Record<string, unknown> = isPlainObject(given) ? given : {};
    const params: Record<string, unknown> = {};
    for (const [name, spec] of Object.entries(template.params ?? {})) {
      if (Object.hasOwn(args, name)) params[name] = args[name];
      else if (spec.default !== undefined) params[name] = spec.default;
      else if (spec.required) {
        this.issue('error', `Template "${raw.use}" needs "${name}"`, {
          node: raw,
          key: 'with',
          path,
        });
        return undefined;
      }
    }
    for (const name of Object.keys(args)) {
      if (!Object.hasOwn(template.params ?? {}, name)) {
        this.issue('warning', `Template "${raw.use}" has no parameter "${name}"`, {
          node: args,
          key: name,
          path: [...path, 'with', name],
        });
      }
    }
    const filled = this.substitute(template.widget, params) as Record<string, unknown>;
    return this.expand(mergeWidget(filled, overrides), path, depth + 1);
  }

  /** Deep-copy a template value, replacing `${name}`. A string that is only `${name}` takes the value itself. */
  substitute(value: unknown, params: Record<string, unknown>): unknown {
    if (typeof value === 'string') {
      const whole = /^\$\{([a-zA-Z_][\w-]*)\}$/.exec(value);
      if (whole && Object.hasOwn(params, whole[1]!)) return params[whole[1]!];
      return value.replace(/\$\{([a-zA-Z_][\w-]*)\}/g, (match, name: string) =>
        Object.hasOwn(params, name) ? String(params[name] ?? '') : match,
      );
    }
    if (Array.isArray(value)) {
      const copy = value.map((item) => this.substitute(item, params));
      this.#sources.link(copy, value);
      return copy;
    }
    if (isPlainObject(value)) {
      const copy: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) copy[key] = this.substitute(item, params);
      this.#sources.link(copy, value);
      return copy;
    }
    return value;
  }

  applyDefaults(widget: Record<string, unknown>, layers: Defaults[]): Record<string, unknown> {
    const type = typeof widget.type === 'string' ? widget.type : '';
    let result: Record<string, unknown> = {};
    for (const layer of layers) {
      if (layer['*']) result = mergeWidget(result, layer['*']);
      if (layer[type]) result = mergeWidget(result, layer[type]);
    }
    // Defaults only fill keys the widget type has, so `*: { color: … }` can't break a label.
    if (isWidgetType(type)) {
      const allowed = new Set(Object.keys((widgetSchema(type) as z.ZodObject).shape));
      result = Object.fromEntries(Object.entries(result).filter(([key]) => allowed.has(key)));
    }
    // `defaults` on a group is for its children, not a key of its own.
    const { defaults: _d, ...own } = widget;
    const merged = mergeWidget(result, own);
    if (widget.defaults !== undefined) merged.defaults = widget.defaults;
    return merged;
  }

  /** Check entity references and templates throughout a page. */
  checkValues(
    node: unknown,
    path: (string | number)[],
    checkRef: CheckRef,
    slots: Set<string> = new Set(),
  ) {
    if (Array.isArray(node)) {
      node.forEach((item, i) => this.checkValues(item, [...path, i], checkRef, slots));
      return;
    }
    if (!isPlainObject(node)) return;
    if (node.action === 'help' && typeof node.topic === 'string') {
      this.checkHelpTopic(node.topic, node, 'topic', [...path, 'topic']);
    }
    let ownSlots = slots;
    if (typeof node.type === 'string' && isWidgetType(node.type)) {
      const spec: WidgetSpec = WIDGETS[node.type];
      ownSlots = new Set(Object.keys(spec.slots));
    }
    for (const [key, value] of Object.entries(node)) {
      const at = [...path, key];
      if (typeof value === 'string') {
        if (isTemplate(value)) {
          const error = checkTemplate(value);
          if (error) this.issue('error', error, { node, key, path: at });
          else for (const ref of expressionRefs(value)) checkRef(ref, node, key, at);
        } else if (key === 'entity' && !(ownSlots.has(value) && typeof node.type !== 'string')) {
          // A state map or condition may name one of its widget's slots instead of an entity.
          checkRef(value, node, key, at);
        }
      } else if (key === 'bind' && isPlainObject(value)) {
        for (const [slot, ref] of Object.entries(value)) {
          if (typeof ref === 'string') checkRef(ref, value, slot, [...at, slot]);
        }
      } else {
        this.checkValues(value, at, checkRef, ownSlots);
      }
    }
  }
}

// ---------- Help ----------

/** `*` matches within one folder, `**` across folders; anything else must match exactly. */
function helpPattern(pattern: string): RegExp {
  const source = pattern
    .split(/(\*\*|\*)/)
    .map((part) =>
      part === '**' ? '.*' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'),
    )
    .join('');
  return new RegExp(`^${source}$`);
}

const byOrderThenTitle = (a: HelpTopic, b: HelpTopic) =>
  a.order !== undefined && b.order !== undefined
    ? a.order - b.order || a.title.localeCompare(b.title)
    : a.order !== undefined
      ? -1
      : b.order !== undefined
        ? 1
        : a.title.localeCompare(b.title);

/**
 * Pick topics by id or pattern, in the patterns' order, each topic once. `unmatched` holds the
 * indexes of patterns that matched nothing.
 */
export function selectHelpTopics(
  patterns: string[],
  catalog: HelpTopic[],
): { topics: HelpTopic[]; unmatched: number[] } {
  const topics: HelpTopic[] = [];
  const unmatched: number[] = [];
  const taken = new Set<string>();
  patterns.forEach((pattern, index) => {
    const regex = helpPattern(pattern);
    const matches = catalog.filter((t) => regex.test(t.id)).sort(byOrderThenTitle);
    if (matches.length === 0) unmatched.push(index);
    for (const topic of matches) {
      if (taken.has(topic.id)) continue;
      taken.add(topic.id);
      topics.push(topic);
    }
  });
  return { topics, unmatched };
}

/** Keep the order, but bring each category's topics together where the category first appears. */
function groupByCategory(topics: HelpTopic[]): HelpTopic[] {
  const groups = new Map<string | undefined, HelpTopic[]>();
  for (const topic of topics) {
    const group = groups.get(topic.category);
    if (group) group.push(topic);
    else groups.set(topic.category, [topic]);
  }
  return [...groups.values()].flat();
}

/** The dashboard as panels may see it: without the lock PIN. */
export function publicDashboard(dashboard: ResolvedDashboard): ResolvedDashboard {
  if (!dashboard.lock?.pin) return dashboard;
  const { pin: _pin, ...lock } = dashboard.lock;
  return { ...dashboard, lock };
}

export function resolveDashboards(
  sources: DashboardSources,
  context: ResolveContext,
): ResolveResult {
  const resolver = new Resolver(sources, context);
  resolver.loadShared();
  const dashboards: ResolvedDashboard[] = [];
  for (const [id, loaded] of Object.entries(sources.dashboards)) {
    const dashboard = resolver.dashboard(id, loaded);
    if (dashboard) dashboards.push(dashboard);
  }
  return { dashboards, issues: resolver.issues };
}

// ---------- Layout helpers shared by panels and tests ----------

/** Which breakpoint a width falls in. */
export function breakpointFor(width: number, breakpoints = DEFAULT_BREAKPOINTS): Breakpoint {
  if (width < breakpoints.phone) return 'phone';
  if (width >= breakpoints.desktop) return 'desktop';
  return 'tablet';
}

/**
 * Pick a per-breakpoint value. A size without its own value borrows the nearest larger one
 * (phone → tablet → desktop), then the nearest smaller one.
 */
export function pickBreakpoint<T>(
  value: PerBreakpoint<T> | undefined,
  bp: Breakpoint,
): T | undefined {
  if (!isPlainObject(value) || !['phone', 'tablet', 'desktop'].some((k) => k in value)) {
    return value as T | undefined;
  }
  const record = value as { [K in Breakpoint]?: T | undefined };
  const order: Record<Breakpoint, Breakpoint[]> = {
    phone: ['phone', 'tablet', 'desktop'],
    tablet: ['tablet', 'desktop', 'phone'],
    desktop: ['desktop', 'tablet', 'phone'],
  };
  for (const key of order[bp]) if (record[key] !== undefined) return record[key];
  return undefined;
}

export type { Action };
