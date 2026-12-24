/**
 * Loads dashboards from the dashboards folder, keeps them current as files change, and decides
 * who may see each one.
 *
 * Folder layout:
 *
 * ```
 * entities.yaml                entity aliases for every dashboard
 * themes/<theme>.yaml (+ css)  themes
 * templates/<name>.yaml        parameterised widgets
 * help/**.md                   help topics (see help.ts)
 * <dashboard>/dashboard.yaml   one dashboard per folder; other files are free to !include
 * ```
 *
 * A dashboard whose new version has errors keeps serving its last good version, so a typo
 * saved during a service doesn't take a panel down. The problems are listed as issues.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  watch,
  type FSWatcher,
} from 'node:fs';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  listsPanel,
  parseEntityId,
  slugify,
  type EntityId,
  type PanelIdentity,
} from '@enlighten/core';
import {
  publicDashboard,
  deviceTable,
  refResolver,
  resolveDashboards,
  type DashboardSources,
  type Issue,
  type Loaded,
  type ResolvedDashboard,
  type NamedDevice,
} from '@enlighten/core/dashboard';
import type { AuthPrincipal } from '../auth/principal.ts';
import type { Logger } from '../logger.ts';
import { HELP_DIR, loadHelp } from './help.ts';
import { loadYaml, SourceRegistry, YamlError } from './yaml.ts';

/** The dashboards folder as the loader sees it: the disk, or the disk with a draft on top. */
export interface DashboardFs {
  read(rel: string): string;
  list(dir: string): string[];
  isFile(rel: string): boolean;
  isDir(rel: string): boolean;
}

/** The files in a folder. Something that can't be read isn't there. */
export function diskFs(root: string): DashboardFs {
  const stat = (rel: string) => {
    try {
      return statSync(path.join(root, rel));
    } catch {
      return undefined;
    }
  };
  return {
    read: (rel) => readFileSync(path.join(root, rel), 'utf8'),
    list: (dir) => {
      try {
        return readdirSync(path.join(root, dir)).sort();
      } catch {
        return [];
      }
    },
    isFile: (rel) => stat(rel)?.isFile() ?? false,
    isDir: (rel) => stat(rel)?.isDirectory() ?? false,
  };
}

/** The disk with some files replaced (text) or removed (null). Paths relative, with `/`. */
export function overlayFs(base: DashboardFs, files: Record<string, string | null>): DashboardFs {
  const changed = Object.entries(files);
  const isFile = (rel: string) =>
    Object.hasOwn(files, rel) ? files[rel] !== null : base.isFile(rel);
  return {
    read: (rel) => {
      if (!Object.hasOwn(files, rel)) return base.read(rel);
      const text = files[rel];
      if (text === null || text === undefined) {
        throw Object.assign(new Error('removed'), { code: 'ENOENT' });
      }
      return text;
    },
    isFile,
    isDir: (rel) =>
      base.isDir(rel) ||
      changed.some(([file, text]) => text !== null && file.startsWith(`${rel}/`)),
    list: (dir) => {
      const prefix = dir === '.' ? '' : `${dir}/`;
      const names = new Set(base.list(dir));
      for (const [file, text] of changed) {
        if (!file.startsWith(prefix)) continue;
        const name = file.slice(prefix.length).split('/')[0]!;
        if (text !== null) names.add(name);
        else if (!file.slice(prefix.length).includes('/')) names.delete(name);
      }
      return [...names].sort();
    },
  };
}

export interface DashboardServiceOptions {
  root: string;
  room: () => { site: { id: string }; room: { id: string } };
  devices: () => NamedDevice[];
  /** Built-in aliases (`service-lock`, `script.room_on`…), which `entities.yaml` overrides. */
  aliases?: () => Record<string, string>;
  /** The rooms a dashboard's `room:` may name. */
  rooms?: () => { id: string; name: string }[];
  log: Logger;
  /** Wait this long after a file changes before reloading, to catch a burst of saves. */
  debounceMs?: number;
}

export interface DashboardSummary {
  id: string;
  title: string;
  icon?: string | undefined;
  /** The room it is for, if its file says. */
  room?: { id: string; name: string } | undefined;
}

/** Files panels may load from the dashboards folder (theme CSS, images, fonts). Never YAML. */
const ASSET_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

/** Folders that are never dashboards: shared files, and automations (see automation/service.ts). */
const RESERVED_DIRS = ['themes', 'templates', HELP_DIR, 'automations', 'scripts', 'scenes'];

export class DashboardService extends EventEmitter<{ changed: [] }> {
  readonly root: string;
  /** The folder on disk. */
  readonly fs: DashboardFs;
  readonly #options: DashboardServiceOptions;
  readonly #log: Logger;
  #sources: DashboardSources = { dashboards: {}, themes: {}, templates: {} };
  #registry = new SourceRegistry();
  #loadIssues: Issue[] = [];
  #dashboards = new Map<string, ResolvedDashboard>();
  #issues: Issue[] = [];
  #resolvedFor = '';
  #filesVersion = 0;
  #loadedAt = 0;
  #watcher: FSWatcher | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(options: DashboardServiceOptions) {
    super();
    this.root = path.resolve(options.root);
    this.#options = options;
    this.fs = diskFs(this.root);
    this.#log = options.log;
  }

  /** Load everything and start watching for changes. */
  start(): void {
    if (!existsSync(this.root)) mkdirSync(this.root, { recursive: true });
    this.reload();
    try {
      this.#watcher = watch(this.root, { recursive: true }, (_event, name) => {
        // Dot folders hold the editor's drafts and history, not config.
        if (name && /^\./.test(String(name))) return;
        this.#scheduleReload();
      });
      this.#watcher.on('error', (error) =>
        this.#log.warn(`Dashboard watcher failed: ${String(error)}`),
      );
    } catch (error) {
      this.#log.warn(
        `Cannot watch the dashboards folder; changes need a restart (${String(error)})`,
      );
    }
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#watcher?.close();
    this.#watcher = undefined;
  }

  #scheduleReload(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.reload(), this.#options.debounceMs ?? 200);
  }

  /** Read every file again. Emits `changed` when what panels see has changed. */
  reload(): void {
    const { sources, registry, issues } = this.#collect(this.fs);
    this.#sources = sources;
    this.#registry = registry;
    this.#loadIssues = issues;
    this.#filesVersion++;
    this.#loadedAt = Date.now();
    this.#resolve(true);
  }

  /** Read every dashboard, theme, template and alias file from `fs`. */
  #collect(fs: DashboardFs): {
    sources: DashboardSources;
    registry: SourceRegistry;
    issues: Issue[];
  } {
    const registry = new SourceRegistry();
    const issues: Issue[] = [];
    const load = (file: string): Loaded | undefined => {
      try {
        return { value: loadYaml(this.root, file, registry, fs.read).value, file };
      } catch (error) {
        const yaml = error instanceof YamlError ? error : undefined;
        issues.push({
          severity: 'error',
          message: error instanceof Error ? error.message : String(error),
          file: yaml?.file ?? file,
          line: yaml?.line,
        });
        return undefined;
      }
    };
    const yamlIn = (dir: string) =>
      fs.list(dir).filter((name) => /\.ya?ml$/.test(name) && fs.isFile(`${dir}/${name}`));

    const sources: DashboardSources = { dashboards: {}, themes: {}, templates: {} };
    for (const name of yamlIn('themes')) {
      const loaded = load(`themes/${name}`);
      if (loaded) sources.themes[name.replace(/\.ya?ml$/, '')] = loaded;
    }
    for (const name of yamlIn('templates')) {
      const loaded = load(`templates/${name}`);
      if (loaded) sources.templates[name.replace(/\.ya?ml$/, '')] = loaded;
    }
    for (const file of ['entities.yaml', 'entities.yml']) {
      if (fs.isFile(file)) sources.entities = load(file);
    }
    const help = loadHelp(this.root);
    sources.help = help.topics;
    issues.push(...help.issues);
    for (const dir of fs.list('.')) {
      if (RESERVED_DIRS.includes(dir) || dir.startsWith('.') || !fs.isDir(dir)) continue;
      const file = ['dashboard.yaml', 'dashboard.yml']
        .map((f) => `${dir}/${f}`)
        .find((f) => fs.isFile(f));
      if (!file) continue;
      const id = slugify(dir);
      const loaded = load(file);
      // A dashboard that won't parse is still listed, so its last good version is kept.
      sources.dashboards[id] = loaded ?? { value: undefined, file };
    }
    return { sources, registry, issues };
  }

  /** What references resolve against: the room, the devices and the built-in aliases. */
  context(): {
    site: string;
    room: string;
    devices: Record<string, string>;
    aliases: Record<string, string>;
  } {
    const { site, room } = this.#options.room();
    return {
      site: site.id,
      room: room.id,
      devices: deviceTable(this.#options.devices()),
      aliases: this.#options.aliases?.() ?? {},
    };
  }

  /** The help topics as loaded, for the editor's pickers and previews. */
  helpTopics(): NonNullable<DashboardSources['help']> {
    return this.#sources.help ?? {};
  }

  /** Dashboard id → its file, as loaded. */
  dashboardFiles(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(this.#sources.dashboards).map(([id, loaded]) => [id, loaded.file]),
    );
  }

  /**
   * Every problem the folder would have with `files` written over it (text, or null to remove a
   * file), without writing anything.
   */
  check(files: Record<string, string | null>): { issues: Issue[]; dashboards: string[] } {
    const { sources, registry, issues } = this.#collect(overlayFs(this.fs, files));
    const { site, room, devices, aliases } = this.context();
    const rooms = this.#options.rooms?.();
    const result = resolveDashboards(
      {
        ...sources,
        help: this.#sources.help,
        dashboards: Object.fromEntries(
          Object.entries(sources.dashboards).filter(([, d]) => d.value !== undefined),
        ),
      },
      { site, room, devices, aliases, sources: registry, ...(rooms ? { rooms } : {}) },
    );
    return {
      issues: [...issues, ...result.issues],
      dashboards: Object.keys(sources.dashboards),
    };
  }

  /** Re-resolve when the files or the devices changed. */
  #resolve(filesChanged = false): void {
    const { site, room } = this.#options.room();
    const devices = deviceTable(this.#options.devices());
    const aliases = this.#options.aliases?.() ?? {};
    const rooms = this.#options.rooms?.();
    const key = JSON.stringify([this.#filesVersion, site.id, room.id, devices, aliases, rooms]);
    if (key === this.#resolvedFor) return;
    this.#resolvedFor = key;

    const result = resolveDashboards(
      {
        ...this.#sources,
        dashboards: Object.fromEntries(
          Object.entries(this.#sources.dashboards).filter(([, d]) => d.value !== undefined),
        ),
      },
      {
        site: site.id,
        room: room.id,
        devices,
        aliases,
        sources: this.#registry,
        ...(rooms ? { rooms } : {}),
      },
    );
    const issues = [...this.#loadIssues, ...result.issues];
    const fresh = new Map(result.dashboards.map((d) => [d.id, d]));
    const next = new Map<string, ResolvedDashboard>();
    for (const id of Object.keys(this.#sources.dashboards)) {
      const file = this.#sources.dashboards[id]!.file;
      const broken = issues.some(
        (i) =>
          i.severity === 'error' && (i.dashboard === id || i.file === file || this.#isShared(i)),
      );
      const previous = this.#dashboards.get(id);
      const candidate = fresh.get(id);
      if (broken && previous) {
        next.set(id, previous);
        issues.push({
          severity: 'warning',
          message: 'Panels are showing the last version without errors until these are fixed',
          dashboard: id,
          file,
        });
      } else if (candidate) {
        next.set(id, candidate);
      }
    }

    const before = JSON.stringify([...this.#dashboards.values()]);
    this.#dashboards = next;
    this.#issues = issues;
    for (const issue of issues) {
      const where = issue.file
        ? `${issue.file}${issue.line ? `:${issue.line}` : ''}`
        : issue.dashboard;
      this.#log[issue.severity === 'error' ? 'error' : 'warn'](
        `Dashboard config: ${where ? `${where}: ` : ''}${issue.path ? `${issue.path}: ` : ''}${issue.message}`,
      );
    }
    if (filesChanged) {
      this.#log.info(
        `Loaded ${next.size} dashboard${next.size === 1 ? '' : 's'} from ${this.root}`,
      );
    }
    if (JSON.stringify([...next.values()]) !== before) this.emit('changed');
  }

  /**
   * Problems in shared files (themes, templates, aliases) can affect every dashboard. A broken
   * help topic is only left out, so it doesn't hold dashboards at their last good version.
   */
  #isShared(issue: Issue): boolean {
    return (
      issue.dashboard === undefined &&
      issue.file !== undefined &&
      !issue.file.includes('/dashboard.y') &&
      !issue.file.startsWith(`${HELP_DIR}/`)
    );
  }

  /**
   * Call when devices are added, removed or renamed, or automations change: what references
   * name may change.
   */
  devicesChanged(): void {
    this.#resolve();
  }

  /** A panel was adopted, renamed or removed: panels may see other dashboards now. */
  panelsChanged(): void {
    this.emit('changed');
  }

  issues(): { issues: Issue[]; loadedAt: number } {
    this.#resolve();
    return { issues: this.#issues, loadedAt: this.#loadedAt };
  }

  /** The dashboards with a reference to one of the device's entities. */
  usesOf(deviceId: string, key?: string): { id: string; title: string }[] {
    this.#resolve();
    return [...this.#dashboards.values()]
      .filter((d) =>
        d.entities.some((id) => {
          const parts = parseEntityId(id);
          return parts?.device === deviceId && (key === undefined || parts.entity === key);
        }),
      )
      .map(({ id, title }) => ({ id, title }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  #allowed(dashboard: ResolvedDashboard, principal: AuthPrincipal): boolean {
    if (principal.kind === 'panel') {
      return listsPanel(dashboard.access.panels, principal.panel);
    }
    if (principal.user.role === 'admin') return true;
    const { technicians } = dashboard.access;
    return technicians === 'all' || technicians.includes(principal.user.username);
  }

  list(principal: AuthPrincipal): DashboardSummary[] {
    this.#resolve();
    return [...this.#dashboards.values()]
      .filter((d) => this.#allowed(d, principal))
      .map(({ id, title, icon, room }) => ({ id, title, icon, ...(room ? { room } : {}) }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  get(id: string, principal: AuthPrincipal): ResolvedDashboard | undefined {
    this.#resolve();
    const dashboard = this.#dashboards.get(id);
    return dashboard && this.#allowed(dashboard, principal)
      ? publicDashboard(dashboard)
      : undefined;
  }

  /**
   * Whether `pin` unlocks the dashboard's lock screen. Undefined when the dashboard isn't
   * there for this principal or has no PIN.
   */
  checkPin(id: string, principal: AuthPrincipal, pin: string): boolean | undefined {
    this.#resolve();
    const dashboard = this.#dashboards.get(id);
    if (!dashboard || !this.#allowed(dashboard, principal) || !dashboard.lock?.pin) {
      return undefined;
    }
    const expected = Buffer.from(dashboard.lock.pin);
    const given = Buffer.from(pin);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  /**
   * Entities the lock screens' emergency buttons use, on the dashboards this panel shows. They
   * stay usable while the service lock holds the panel.
   */
  emergencyEntities(panel: PanelIdentity): Set<EntityId> {
    this.#resolve();
    const principal = { kind: 'panel', panel } as AuthPrincipal;
    const ids = new Set<EntityId>();
    for (const dashboard of this.#dashboards.values()) {
      const tap = dashboard.lock?.emergency?.tap;
      if (!tap || !this.#allowed(dashboard, principal)) continue;
      const resolve = refResolver(dashboard.refs);
      for (const action of Array.isArray(tap) ? tap : [tap]) {
        const id = action.action === 'call' && action.entity ? resolve(action.entity) : undefined;
        if (id) ids.add(id);
      }
    }
    return ids;
  }

  /** The absolute path and content type of an asset panels may load, or undefined. */
  asset(rel: string): { file: string; type: string } | undefined {
    const type = ASSET_TYPES[path.extname(rel).toLowerCase()];
    if (!type) return undefined;
    const file = path.resolve(this.root, rel);
    if (!file.startsWith(this.root + path.sep) || !this.fs.isFile(path.relative(this.root, file))) {
      return undefined;
    }
    return { file, type };
  }
}
