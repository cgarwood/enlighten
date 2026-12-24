/**
 * Loads automations, scripts, scenes, checklists and the service-lock rules from the config folder, keeps
 * them current as files change, and runs them.
 *
 * ```
 * entities.yaml           entity aliases, shared with dashboards
 * automations/<id>.yaml   automations (triggers → conditions → actions)
 * scripts/<id>.yaml       scripts (actions, run on request)
 * scenes/<id>.yaml        scenes (target states)
 * checklists/<id>.yaml    checklists (items people tick off)
 * service-lock.yaml       which panels the service lock applies to
 * ```
 *
 * Each one becomes an entity of the built-in Enlighten device: `automation.<id>` (a switch that
 * turns it on and off, and a `run` to start or stop it), `script.<id>` (`run`) and
 * `scene.<id>` (`trigger`) and `checklist.<id>` (`checklist`). Like dashboards, an item whose new version has errors keeps its
 * last good version, so a typo saved on a Sunday morning doesn't cancel the 9:55 lock.
 */
import { existsSync, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { z } from 'zod';
import {
  CAPABILITIES,
  isCapabilityType,
  parseEntityId,
  slugify,
  validateActionParams,
  type CommandOrigin,
  type CommandResult,
  type EntityId,
  type LocalEntityDefinition,
  type Room,
  type RunState,
} from '@enlighten/core';
import {
  actionKind,
  AutomationConfig,
  ChecklistConfig,
  SceneConfig,
  ScriptConfig,
  ServiceLockFile,
  retryProblems,
  sceneCommands,
  type Action,
  type SceneCommand,
} from '@enlighten/core/automation';
import {
  checkTemplate,
  deviceTable,
  EntitiesFile,
  expressionRefs,
  expressionRooms,
  refResolver,
  resolveRef,
  type Issue,
  type NamedDevice,
  type RefTable,
} from '@enlighten/core/dashboard';
import type { RawCommand } from '../commands/router.ts';
import { memoryTicks, type ChecklistTicks } from '../db/checklist-ticks.ts';
import { HELP_DIR, helpTopicId } from '../dashboards/help.ts';
import { diskFs, overlayFs, type DashboardFs } from '../dashboards/service.ts';
import { loadYaml, SourceRegistry, YamlError } from '../dashboards/yaml.ts';
import type { Logger } from '../logger.ts';
import type { StateStore } from '../state/store.ts';
import { Checklist, checklistMeta } from './checklist.ts';
import { whyConditionsFail } from './conditions.ts';
import { asList, withVars, type EngineContext } from './context.ts';
import { Routine } from './routine.ts';
import { isOptionalStep } from './runner.ts';
import type { ServiceLock } from './service-lock.ts';
import {
  SYSTEM_DEVICE_ID,
  SYSTEM_DEVICE_LABEL,
  type SystemDevice,
  type SystemEntity,
  type SystemEntitySource,
} from './system-device.ts';
import { armTrigger, type Disarm } from './triggers.ts';

export const KINDS = ['automation', 'script', 'scene', 'checklist'] as const;
export type ItemKind = (typeof KINDS)[number];
const FOLDERS: Record<ItemKind, string> = {
  automation: 'automations',
  script: 'scripts',
  scene: 'scenes',
  checklist: 'checklists',
};
/** Items on all a checklist's sections together. */
const MAX_CHECKLIST_ITEMS = 500;
export const LOCK_FILE = 'service-lock.yaml';
/** Folders and files this service reads (help only to check that steps' guides exist); changes elsewhere are the dashboards' business. */
const WATCHED = [...Object.values(FOLDERS), HELP_DIR, LOCK_FILE, 'entities.yaml', 'entities.yml'];

type Parsed =
  | { kind: 'automation'; config: AutomationConfig }
  | { kind: 'script'; config: z.infer<typeof ScriptConfig> }
  | { kind: 'scene'; config: SceneConfig; commands: [ref: string, SceneCommand[]][] }
  | { kind: 'checklist'; config: ChecklistConfig };

interface Item {
  /** The entity key, e.g. `script.room_on`. */
  key: string;
  id: string;
  file: string;
  name: string;
  description: string | undefined;
  parsed: Parsed;
  /** The config as JSON, to tell whether a reload changed it. */
  json: string;
}

/** What the files say, not yet applied. */
interface Loaded {
  items: Map<string, Item>;
  issues: Issue[];
  /** About items that keep their last good version. */
  kept: Issue[];
  fileKeys: Map<string, string[]>;
  /** Files that didn't load. */
  broken: Set<string>;
  aliases: Record<string, string>;
  userAliases: Record<string, string>;
  lockConfig: z.infer<typeof ServiceLockFile>;
}

/** An entity as references name it, for completing them while typing. */
export interface RefInfo {
  ref: string;
  id: string;
  name: string;
  capabilities: string[];
}

/** What the API lists. Live state comes from the entities. */
export interface AutomationSummary {
  key: string;
  kind: ItemKind;
  id: string;
  name: string;
  description?: string | undefined;
  file: string;
  entityId: string;
  /** The room its file gives, if any. */
  room?: string;
}

interface Live {
  item: Item;
  routine?: Routine;
  checklist?: Checklist;
  disarms: Disarm[];
}

export interface AutomationServiceOptions {
  root: string;
  store: StateStore;
  device: SystemDevice;
  lock: ServiceLock;
  execute: (command: RawCommand, origin: CommandOrigin) => Promise<CommandResult>;
  room: () => { site: { id: string }; room: { id: string } };
  devices: () => NamedDevice[];
  /** The rooms (Admin › Rooms) that room targets, templates and `room:` may name. */
  rooms?: () => Room[];
  /** Which automations are turned on, remembered across restarts. */
  loadEnabled: () => unknown;
  saveEnabled: (enabled: Record<string, boolean>) => void;
  /** Where checklists keep their ticks; in memory only without it. */
  checklistTicks?: ChecklistTicks;
  /**
   * Other names for the Enlighten device's entities, by entity key: `variable.walk_in`. Call
   * {@link AutomationService.reload} when they change.
   */
  systemAliases?: () => Record<string, string>;
  log: Logger;
  debounceMs?: number;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

export class AutomationService extends EventEmitter<{ changed: [] }> implements SystemEntitySource {
  readonly root: string;
  readonly fs: DashboardFs;
  readonly #options: AutomationServiceOptions;
  readonly #log: Logger;
  readonly #ctx: EngineContext;
  #live = new Map<string, Live>();
  /** Item keys each file gave last time it loaded, to keep them if the file breaks. */
  #fileKeys = new Map<string, string[]>();
  #issues: Issue[] = [];
  #loadedAt = 0;
  #aliases: Record<string, string> = {};
  /** Aliases from `entities.yaml`. */
  #userAliases: Record<string, string> = {};
  #table: RefTable | undefined;
  #resolve: (ref: string) => EntityId | undefined = () => undefined;
  #lockConfig: z.infer<typeof ServiceLockFile> = {};
  #enabled: Record<string, boolean>;
  readonly #ticks: ChecklistTicks;
  #startupListeners = new Set<() => void>();
  #started = false;
  #watcher: FSWatcher | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(options: AutomationServiceOptions) {
    super();
    this.root = path.resolve(options.root);
    this.fs = diskFs(this.root);
    this.#options = options;
    this.#log = options.log;
    this.#ticks = options.checklistTicks ?? memoryTicks();
    const saved = options.loadEnabled();
    this.#enabled = isPlainObject(saved)
      ? (Object.fromEntries(
          Object.entries(saved).filter(([, v]) => typeof v === 'boolean'),
        ) as Record<string, boolean>)
      : {};
    this.#ctx = {
      store: options.store,
      resolve: (ref) => this.#resolve(ref),
      resolveDevice: (ref) => this.#table?.devices[ref],
      roomEntities: (room) => {
        if (!(options.rooms?.() ?? []).some((r) => r.id === room)) return undefined;
        return options.store
          .snapshot('*')
          .filter(
            ({ definition }) =>
              definition.room?.id === room && definition.deviceId !== SYSTEM_DEVICE_ID,
          )
          .map(({ definition }) => definition.id);
      },
      execute: options.execute,
      onStartup: (listener) => {
        this.#startupListeners.add(listener);
        return () => this.#startupListeners.delete(listener);
      },
      log: options.log,
    };
    options.device.addSource(this);
  }

  /** Load everything, start watching, and fire `startup` triggers once. */
  start(): void {
    this.reload();
    if (existsSync(this.root)) {
      try {
        this.#watcher = watch(this.root, { recursive: true }, (_event, file) => {
          const rel = String(file ?? '')
            .split(path.sep)
            .join('/');
          if (!file || WATCHED.some((w) => rel === w || rel.startsWith(`${w}/`))) {
            this.#scheduleReload();
          }
        });
        this.#watcher.on('error', (error) =>
          this.#log.warn(`Automation watcher failed: ${String(error)}`),
        );
      } catch (error) {
        this.#log.warn(
          `Cannot watch for automation changes; they need a restart (${String(error)})`,
        );
      }
    }
    if (!this.#started) {
      this.#started = true;
      for (const listener of [...this.#startupListeners]) listener();
    }
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#watcher?.close();
    this.#watcher = undefined;
    for (const live of this.#live.values()) this.#dispose(live);
    this.#live.clear();
  }

  #scheduleReload(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.reload(), this.#options.debounceMs ?? 200);
  }

  // ---------- Entities ----------

  entities(): SystemEntity[] {
    return [...this.#live.values()].map((live) => this.#entity(live));
  }

  #entity(live: Live): SystemEntity {
    const { item } = live;
    const definition: LocalEntityDefinition = {
      key: item.key,
      name: item.name,
      capabilities:
        item.parsed.kind === 'scene'
          ? { trigger: {} }
          : item.parsed.kind === 'checklist'
            ? { checklist: checklistMeta(item.parsed.config) }
            : item.parsed.kind === 'automation'
              ? { switch: {}, run: {} }
              : { run: {} },
    };
    return {
      definition,
      handle: async (command, origin) => {
        const by = origin ?? { kind: 'system' as const };
        if (command.capability === 'trigger') return this.#recall(item, by);
        if (command.capability === 'checklist' && live.checklist) {
          const who = this.#who(by);
          if (command.action === 'reset') return live.checklist.reset(who);
          const { item: entry } = command.params;
          return command.action === 'check'
            ? live.checklist.check(entry, who)
            : live.checklist.uncheck(entry, who);
        }
        if (command.capability === 'switch') {
          this.setEnabled(
            item.key,
            command.action === 'toggle' ? !this.#isEnabled(item) : command.params.on,
          );
          return { ok: true };
        }
        if (command.capability === 'run' && live.routine) {
          if (command.action === 'stop') {
            live.routine.stop();
            return { ok: true };
          }
          if (command.action === 'confirm') {
            const { step, startedAt } = command.params;
            const who = by.kind === 'client' ? by.actor?.name : undefined;
            return live.routine.confirm(step, startedAt, who);
          }
          // Starting by hand skips the automation's conditions, as in Home Assistant.
          return live.routine.start(by, 'started by hand');
        }
        return { ok: false, error: { code: 'unsupported', message: 'Not supported' } };
      },
    };
  }

  /** Who ticks a checklist's item: the panel or person, or the automation's name. */
  #who(origin: CommandOrigin): string | undefined {
    if (origin.kind === 'client') return origin.actor?.name;
    if (origin.kind === 'automation') {
      return this.#live.get(origin.automationId)?.item.name ?? origin.automationId;
    }
    return undefined;
  }

  /** Aliases dashboards and automations get for free: `service-lock`, `script.room_on`… */
  aliases(): Record<string, string> {
    return this.#aliases;
  }

  list(): AutomationSummary[] {
    return [...this.#live.values()]
      .map(({ item }): AutomationSummary => {
        const room = roomOf(item);
        return {
          key: item.key,
          kind: item.parsed.kind,
          id: item.id,
          name: item.name,
          description: item.description,
          file: item.file,
          entityId: this.#options.device.entityId(item.key),
          ...(room ? { room } : {}),
        };
      })
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  }

  issues(): { issues: Issue[]; loadedAt: number } {
    return { issues: this.#issues, loadedAt: this.#loadedAt };
  }

  /** The rooms items' files put them in, by entity key (`script.kids_off` → `kids-room`). */
  rooms(): Map<string, string> {
    const out = new Map<string, string>();
    for (const { item } of this.#live.values()) {
      const room = roomOf(item);
      if (room) out.set(item.key, room);
    }
    return out;
  }

  /** The routine behind a script or automation, for tests. */
  routine(key: string): Routine | undefined {
    return this.#live.get(key)?.routine;
  }

  #isEnabled(item: Item): boolean {
    if (item.parsed.kind !== 'automation') return true;
    return this.#enabled[item.key] ?? item.parsed.config.initial_state ?? true;
  }

  /** Turn an automation on or off. Off stops its triggers and any run in progress. */
  setEnabled(key: string, on: boolean): void {
    const live = this.#live.get(key);
    if (!live || live.item.parsed.kind !== 'automation') return;
    const was = this.#isEnabled(live.item);
    this.#enabled[key] = on;
    this.#options.saveEnabled(this.#enabled);
    if (was === on) return;
    this.#log.info(`${key} turned ${on ? 'on' : 'off'}`);
    if (on) this.#arm(live);
    else {
      this.#disarm(live);
      live.routine?.stop();
    }
    this.#options.device.setState(key, 'switch', { on });
  }

  // ---------- Loading ----------

  /** Read every file again and apply the differences. */
  reload(): void {
    const loaded = this.#collect(this.fs);
    const { items } = loaded;
    const issues = [...loaded.issues, ...loaded.kept];
    this.#fileKeys = loaded.fileKeys;
    this.#lockConfig = loaded.lockConfig;
    this.#aliases = loaded.aliases;
    this.#userAliases = loaded.userAliases;
    this.#buildTable();
    this.#issues = issues;
    this.#loadedAt = Date.now();
    for (const i of issues) {
      this.#log[i.severity === 'error' ? 'error' : 'warn'](
        `Automation config: ${i.file ?? ''}${i.line ? `:${i.line}` : ''}: ${i.message}`,
      );
    }
    this.#apply(items);
    this.#pruneTicks(loaded.broken);
    this.#log.info(
      `Loaded ${items.size} automation${items.size === 1 ? '' : 's'}, scripts, scenes and checklists from ${this.root}`,
    );
  }

  /**
   * What loading would find with some files replaced (null: removed), without changing anything:
   * the problems, and the names of what is running now and would be stopped. `focus` is a file
   * someone is editing, looked at more closely.
   */
  check(
    texts: Record<string, string | null>,
    focus?: string,
  ): { issues: Issue[]; stops: string[] } {
    const fs = overlayFs(this.fs, texts);
    const { items, issues } = this.#collect(fs);
    if (focus !== undefined && fs.isFile(focus)) {
      const error = (message: string, file: string, line?: number) =>
        issues.push({ severity: 'error', message, file, line });
      try {
        const { value } = loadYaml(this.root, focus, new SourceRegistry(), fs.read);
        // Loading takes an empty file as "nothing here", which would drop what it had.
        if (value === null) error('The file is empty; delete it instead', focus);
      } catch (e) {
        const file = e instanceof YamlError ? e.file : focus;
        const message = e instanceof Error ? e.message : String(e);
        // Loading reports the files it reads itself; not a piece nothing includes yet.
        if (!issues.some((i) => i.file === file && i.message === message)) {
          error(message, file, e instanceof YamlError ? e.line : undefined);
        }
      }
    }
    const stops = [...this.#live.values()]
      .filter(({ item, routine }) => {
        return routine?.state.state === 'running' && !sameItem(item, items.get(item.key));
      })
      .map(({ item }) => item.name);
    return { issues, stops };
  }

  /** Read and check every file. */
  #collect(fs: DashboardFs): Loaded {
    const registry = new SourceRegistry();
    const issues: Issue[] = [];
    const issue = (
      severity: Issue['severity'],
      message: string,
      file: string,
      node?: object,
      key?: string | number,
    ) => {
      const at = node ? registry.locate(node, key) : undefined;
      issues.push({ severity, message, file: at?.file ?? file, line: at?.line });
    };
    const load = (file: string): unknown => {
      try {
        return loadYaml(this.root, file, registry, fs.read).value;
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
    const zodIssues = (
      error: z.ZodError,
      raw: unknown,
      file: string,
      prefix: (string | number)[] = [],
    ) => {
      for (const zi of error.issues) {
        const { node, key } = locateNode(raw, zi.path as (string | number)[]);
        const where = [...prefix, ...zi.path].map(String).join('.');
        issue('error', `${where ? `${where}: ` : ''}${zi.message}`, file, node, key);
      }
    };

    // Aliases and devices, for checking references.
    let userAliases: Record<string, string> = {};
    for (const file of ['entities.yaml', 'entities.yml']) {
      if (!fs.isFile(file)) continue;
      const parsed = EntitiesFile.safeParse(load(file) ?? {});
      if (parsed.success) userAliases = parsed.data;
    }

    const raws = new Map<string, unknown>();
    const items = new Map<string, Item>();
    const brokenFiles = new Set<string>();
    const brokenKeys = new Set<string>();
    const fileKeys = new Map<string, string[]>();
    for (const kind of KINDS) {
      for (const file of yamlIn(fs, FOLDERS[kind])) {
        const raw = load(file);
        if (raw === undefined) {
          brokenFiles.add(file);
          continue;
        }
        raws.set(file, raw);
        const base = path.basename(file).replace(/\.ya?ml$/, '');
        const entries: { raw: unknown; prefix: (string | number)[] }[] = Array.isArray(raw)
          ? raw.map((r, i) => ({ raw: r, prefix: [i] }))
          : raw === null
            ? []
            : [{ raw, prefix: [] }];
        const keys: string[] = [];
        for (const { raw: entry, prefix } of entries) {
          const declared =
            isPlainObject(entry) && typeof entry.id === 'string' ? entry.id : undefined;
          const id =
            declared ??
            (Array.isArray(raw) ? undefined : ID_PATTERN.test(base) ? base : slugify(base));
          if (!id) {
            issue(
              'error',
              `${prefix.join('.')}: give each item in a list an id`,
              file,
              isPlainObject(entry) ? entry : undefined,
            );
            brokenFiles.add(file);
            continue;
          }
          const key = `${kind}.${id}`;
          keys.push(key);
          if (items.has(key)) {
            issue(
              'error',
              `Another file already defines ${key} (${items.get(key)!.file})`,
              file,
              isPlainObject(entry) ? entry : undefined,
            );
            continue;
          }
          const parsed = this.#parse(kind, entry, file, prefix, zodIssues, issue);
          if (!parsed) {
            brokenKeys.add(key);
            continue;
          }
          const config = parsed.config as { alias?: string; name?: string; description?: string };
          items.set(key, {
            key,
            id,
            file,
            name: config.alias ?? config.name ?? id,
            description: config.description,
            parsed,
            json: JSON.stringify(parsed),
          });
        }
        fileKeys.set(file, keys);
      }
    }

    // A broken file or item keeps its last good version.
    const kept = new Set<string>();
    const keptIssues: Issue[] = [];
    for (const file of brokenFiles) {
      for (const key of this.#fileKeys.get(file) ?? []) kept.add(key);
      if (!fileKeys.has(file) && this.#fileKeys.has(file))
        fileKeys.set(file, this.#fileKeys.get(file)!);
    }
    for (const key of brokenKeys) kept.add(key);
    for (const key of kept) {
      const previous = this.#live.get(key)?.item;
      if (!previous || items.has(key)) continue;
      items.set(key, previous);
      keptIssues.push({
        severity: 'warning',
        message: `${key} keeps running its last version without errors until these are fixed`,
        file: previous.file,
      });
    }

    // The service lock's rules.
    let lockConfig: z.infer<typeof ServiceLockFile> = {};
    if (fs.isFile(LOCK_FILE)) {
      const raw = load(LOCK_FILE);
      const parsed = ServiceLockFile.safeParse(raw ?? {});
      if (raw !== undefined) raws.set(LOCK_FILE, raw);
      if (parsed.success) lockConfig = parsed.data;
      else if (raw !== undefined) zodIssues(parsed.error, raw, LOCK_FILE);
    }

    const aliases = builtInAliases([...items.keys()], this.#options.systemAliases?.() ?? {});
    this.#checkRefs(raws, registry, issues, this.#tableWith({ ...aliases, ...userAliases }));
    this.#checkHelp(items, raws, issue, fs);
    return {
      items,
      issues,
      kept: keptIssues,
      fileKeys,
      broken: brokenFiles,
      aliases,
      userAliases,
      lockConfig,
    };
  }

  #parse(
    kind: ItemKind,
    raw: unknown,
    file: string,
    prefix: (string | number)[],
    zodIssues: (
      error: z.ZodError,
      raw: unknown,
      file: string,
      prefix?: (string | number)[],
    ) => void,
    issue: (
      severity: Issue['severity'],
      message: string,
      file: string,
      node?: object,
      key?: string | number,
    ) => void,
  ): Parsed | undefined {
    const schema =
      kind === 'automation'
        ? AutomationConfig
        : kind === 'script'
          ? ScriptConfig
          : kind === 'scene'
            ? SceneConfig
            : ChecklistConfig;
    const result = schema.safeParse(raw);
    if (!result.success) {
      zodIssues(result.error, raw, file, prefix);
      return undefined;
    }
    let ok = true;
    if (kind === 'checklist') {
      const config = result.data as ChecklistConfig;
      const seen = new Set<string>();
      let count = 0;
      config.sections.forEach((section, s) => {
        section.items.forEach((entry, i) => {
          count++;
          if (!seen.has(entry.id)) {
            seen.add(entry.id);
            return;
          }
          const rawSections = isPlainObject(raw) ? raw.sections : undefined;
          const rawItems = Array.isArray(rawSections)
            ? (rawSections[s] as Record<string, unknown> | undefined)?.items
            : undefined;
          const node = Array.isArray(rawItems) ? (rawItems[i] as unknown) : undefined;
          issue(
            'error',
            `Another item already has the id "${entry.id}"`,
            file,
            isPlainObject(node) ? node : undefined,
            'id',
          );
          ok = false;
        });
      });
      if (count > MAX_CHECKLIST_ITEMS) {
        issue(
          'error',
          `A checklist holds at most ${MAX_CHECKLIST_ITEMS} items; this one has ${count}`,
          file,
          isPlainObject(raw) ? raw : undefined,
          'sections',
        );
        ok = false;
      }
      return ok ? { kind, config } : undefined;
    }
    // Actions name real capabilities and actions, with parameters that fit.
    const checkActions = (node: unknown, rawNode: unknown) => {
      if (Array.isArray(node)) {
        node.forEach((n, i) => checkActions(n, Array.isArray(rawNode) ? rawNode[i] : undefined));
        return;
      }
      if (!isPlainObject(node)) return;
      if (typeof node.action === 'string' && isPlainObject(node.target)) {
        const [capability, action] = node.action.split('.') as [string, string];
        const at = isPlainObject(rawNode) ? rawNode : undefined;
        if (!isCapabilityType(capability)) {
          issue('error', `"${capability}" is not a capability`, file, at, 'action');
          ok = false;
        } else if (!Object.hasOwn(CAPABILITIES[capability].actions, action)) {
          issue('error', `${capability} has no action "${action}"`, file, at, 'action');
          ok = false;
        } else if (!JSON.stringify(node.data ?? {}).includes('{{')) {
          const checked = validateActionParams(capability, action, node.data ?? {});
          if (!checked.ok) {
            issue('error', `${node.action} data: ${checked.error}`, file, at, 'data');
            ok = false;
          }
        }
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'target' || key === 'data') continue;
        checkActions(value, isPlainObject(rawNode) ? rawNode[key] : undefined);
      }
    };
    if (kind === 'scene') {
      const config = result.data as SceneConfig;
      const commands: [string, SceneCommand[]][] = [];
      for (const [ref, states] of Object.entries(config.entities)) {
        const converted = sceneCommands(states);
        const rawEntities =
          isPlainObject(raw) && isPlainObject(raw.entities) ? raw.entities : undefined;
        if (!converted.ok) {
          issue('error', `${ref}: ${converted.error}`, file, rawEntities, ref);
          ok = false;
        } else commands.push([ref, converted.value]);
      }
      return ok ? { kind, config, commands } : undefined;
    }
    checkActions(result.data, raw);
    const stepsKey = kind === 'automation' ? 'actions' : 'sequence';
    const rawSteps = isPlainObject(raw) ? raw[stepsKey] : undefined;
    checkSteps(
      asList((result.data as Record<string, unknown>)[stepsKey] as Action | Action[]),
      (index, key, message) => {
        const node = Array.isArray(rawSteps) ? (rawSteps[index] as unknown) : rawSteps;
        issue('error', message, file, isPlainObject(node) ? node : undefined, key);
        ok = false;
      },
    );
    // Retrying waits have steps they can resend.
    for (const problem of retryProblems(
      (result.data as Record<string, unknown>)[stepsKey] as Action | Action[],
    )) {
      let node: unknown = rawSteps;
      for (const part of problem.path) {
        node = isPlainObject(node) || Array.isArray(node) ? (node as never)[part] : undefined;
      }
      issue('error', problem.message, file, isPlainObject(node) ? node : undefined, problem.key);
      ok = false;
    }
    if (!ok) return undefined;
    return kind === 'automation'
      ? { kind, config: result.data as AutomationConfig }
      : { kind: 'script', config: result.data as z.infer<typeof ScriptConfig> };
  }

  /** Manual steps whose guide isn't there. */
  #checkHelp(
    items: Map<string, Item>,
    raws: Map<string, unknown>,
    issue: (
      severity: Issue['severity'],
      message: string,
      file: string,
      node?: object,
      key?: string,
    ) => void,
    fs: DashboardFs,
  ): void {
    const topics = new Set(helpFiles(fs).map(helpTopicId));
    const visit = (node: unknown, file: string): void => {
      if (Array.isArray(node)) return node.forEach((n) => visit(n, file));
      if (!isPlainObject(node)) return;
      // A manual step, or a checklist's item.
      const step = typeof node.manual === 'string';
      const entry = typeof node.title === 'string' && typeof node.id === 'string';
      if ((step || entry) && typeof node.help === 'string') {
        const topic = node.help.split('#')[0]!;
        if (!topics.has(topic)) {
          issue('warning', `No help topic "${topic}" (looked in help/)`, file, node, 'help');
        }
        return;
      }
      Object.values(node).forEach((n) => visit(n, file));
    };
    for (const file of new Set([...items.values()].map((i) => i.file))) {
      const raw = raws.get(file);
      // In a checklist, only its items have help.
      if (file.startsWith(`${FOLDERS.checklist}/`)) {
        const entries = (Array.isArray(raw) ? raw : [raw]).flatMap((list) =>
          isPlainObject(list) && Array.isArray(list.sections)
            ? list.sections.flatMap((section) =>
                isPlainObject(section) && Array.isArray(section.items) ? section.items : [],
              )
            : [],
        );
        visit(entries, file);
      } else visit(raw, file);
    }
  }

  /** Entity references that don't resolve, and templates that don't compile. */
  #checkRefs(
    raws: Map<string, unknown>,
    registry: SourceRegistry,
    issues: Issue[],
    table: RefTable,
  ): void {
    const check = (ref: string, file: string, node: object, key: string | number) => {
      const result = resolveRef(ref, table);
      if (!result.ok) {
        const at = registry.locate(node, key);
        issues.push({
          severity: 'warning',
          message: result.error,
          file: at?.file ?? file,
          line: at?.line,
        });
      }
    };
    const rooms = new Set((this.#options.rooms?.() ?? []).map((r) => r.id));
    const checkRoom = (room: string, file: string, node: object, key: string | number) => {
      if (rooms.has(room)) return;
      const at = registry.locate(node, key);
      issues.push({
        severity: 'warning',
        message: rooms.size
          ? `No room "${room}" (rooms: ${[...rooms].join(', ')})`
          : `No room "${room}": this server has no rooms yet (Admin › Rooms)`,
        file: at?.file ?? file,
        line: at?.line,
      });
    };
    // Walk what was read from each file: the parsed copies have no line numbers.
    for (const [file, raw] of raws) {
      walk(
        raw,
        (ref, node, key) => check(ref, file, node, key),
        (text, node, key) => {
          const error = checkTemplate(text);
          if (error) {
            const at = registry.locate(node, key);
            issues.push({
              severity: 'error',
              message: error,
              file: at?.file ?? file,
              line: at?.line,
            });
          } else {
            for (const ref of expressionRefs(text)) check(ref, file, node, key);
            for (const room of expressionRooms(text)) checkRoom(room, file, node, key);
          }
        },
        (device, node, key) => {
          if (table.devices[device] === undefined) {
            const at = registry.locate(node, key);
            issues.push({
              severity: 'warning',
              message: `No device "${device}"`,
              file: at?.file ?? file,
              line: at?.line,
            });
          }
        },
        (room, node, key) => checkRoom(room, file, node, key),
      );
    }
  }

  #tableWith(aliases: Record<string, string>): RefTable {
    const { site, room } = this.#options.room();
    return {
      site: site.id,
      room: room.id,
      aliases,
      devices: deviceTable([
        ...this.#options.devices(),
        { id: SYSTEM_DEVICE_ID, label: SYSTEM_DEVICE_LABEL },
      ]),
    };
  }

  #buildTable(): void {
    this.#table = this.#tableWith({ ...this.#aliases, ...this.#userAliases });
    this.#resolve = refResolver(this.#table);
    const allow = new Set<string>();
    for (const ref of this.#lockConfig.allow ?? []) {
      const id = this.#resolve(ref);
      if (id) allow.add(id);
    }
    const { panels, rooms } = this.#lockConfig;
    this.#options.lock.setRules({
      // Rooms alone hold only those rooms' panels.
      panels: panels ?? (rooms ? [] : 'all'),
      rooms: new Set(rooms ?? []),
      allow,
    });
  }

  /** Rooms were added or removed: check what names them again. */
  roomsChanged(): void {
    this.reload();
  }

  /** Devices were added, removed or renamed: references may point elsewhere now. */
  devicesChanged(): void {
    const before = JSON.stringify(this.#table);
    this.#buildTable();
    if (JSON.stringify(this.#table) === before) return;
    for (const live of this.#live.values()) {
      if (live.disarms.length > 0) {
        this.#disarm(live);
        this.#arm(live);
      }
    }
  }

  /** Every entity by the names config would use: its aliases, else `device/key`. */
  refs(): RefInfo[] {
    const table = this.#table;
    if (!table) return [];
    const names = new Map(this.#options.devices().map((d) => [d.id, slugify(d.label)]));
    const out: RefInfo[] = [];
    const add = (ref: string, id: EntityId) => {
      const definition = this.#options.store.get(id)?.definition;
      if (!definition) return;
      out.push({
        ref,
        id,
        name: definition.name,
        capabilities: Object.keys(definition.capabilities),
      });
    };
    for (const alias of Object.keys(table.aliases)) {
      const id = this.#resolve(alias);
      if (id) add(alias, id);
    }
    for (const { definition } of this.#options.store.snapshot('*')) {
      const parts = parseEntityId(definition.id);
      if (!parts || parts.device === SYSTEM_DEVICE_ID) continue;
      const name = names.get(parts.device);
      const device = name && table.devices[name] === parts.device ? name : parts.device;
      add(`${device}/${parts.entity}`, definition.id);
    }
    return out;
  }

  /**
   * What refers to the device, or to one entity of it: automations, scripts, scenes and the
   * service lock's rules. `besides` leaves out what one file defines.
   */
  usesOf(
    deviceId: string,
    { key, besides }: { key?: string; besides?: string } = {},
  ): { kind: ItemKind | 'service-lock'; name: string }[] {
    const uses = (config: unknown) => {
      let found = false;
      const onRef = (ref: string) => {
        const id = this.#resolve(ref);
        const parts = id && parseEntityId(id);
        if (parts && parts.device === deviceId && (key === undefined || parts.entity === key)) {
          found = true;
        }
      };
      walk(
        config,
        onRef,
        (text) => !checkTemplate(text) && expressionRefs(text).forEach(onRef),
        (device) => {
          if (key === undefined && this.#table?.devices[device] === deviceId) found = true;
        },
      );
      return found;
    };
    const out: ReturnType<AutomationService['usesOf']> = [...this.#live.values()]
      .filter(({ item }) => item.file !== besides && uses(item.parsed.config))
      .map(({ item }) => ({ kind: item.parsed.kind, name: item.name }));
    if (besides !== LOCK_FILE && uses(this.#lockConfig))
      out.push({ kind: 'service-lock', name: 'Service lock' });
    return out;
  }

  // ---------- Applying ----------

  #apply(items: Map<string, Item>): void {
    const next = new Map<string, Live>();
    let entitiesChanged = false;
    for (const [key, item] of items) {
      const current = this.#live.get(key);
      if (current && sameItem(current.item, item)) {
        current.item = item;
        next.set(key, current);
        continue;
      }
      if (current) this.#dispose(current);
      entitiesChanged = true;
      next.set(key, this.#create(item, current?.routine?.state));
    }
    for (const [key, live] of this.#live) {
      if (!next.has(key)) {
        this.#dispose(live);
        entitiesChanged = true;
      }
    }
    this.#live = next;
    if (entitiesChanged) {
      this.#options.device.refresh();
      // A new entity starts without state; publish it.
      for (const live of next.values()) this.#publish(live);
    }
    this.emit('changed');
  }

  #create(item: Item, previous: RunState | undefined): Live {
    const live: Live = { item, disarms: [] };
    if (item.parsed.kind === 'checklist') {
      live.checklist = new Checklist({
        key: item.key,
        id: item.id,
        config: item.parsed.config,
        ctx: this.#ctx,
        ticks: this.#ticks,
        publish: (state) => this.#options.device.setState(item.key, 'checklist', state),
      });
    } else if (item.parsed.kind !== 'scene') {
      const config = item.parsed.config;
      const actions = asList(
        item.parsed.kind === 'automation'
          ? item.parsed.config.actions
          : item.parsed.config.sequence,
      ) as Action[];
      live.routine = new Routine(
        {
          key: item.key,
          name: item.key,
          mode: config.mode ?? 'single',
          max: config.max ?? 10,
          actions,
          ctx: this.#ctx,
          publish: (state) => this.#options.device.setState(item.key, 'run', state),
        },
        previous,
      );
    }
    if (this.#isEnabled(item)) this.#arm(live);
    return live;
  }

  #publish(live: Live): void {
    const { item, routine } = live;
    if (routine) this.#options.device.setState(item.key, 'run', routine.state);
    live.checklist?.publish();
    if (item.parsed.kind === 'automation') {
      this.#options.device.setState(item.key, 'switch', { on: this.#isEnabled(item) });
    }
  }

  #arm(live: Live): void {
    const { item } = live;
    if (item.parsed.kind !== 'automation' || live.disarms.length > 0) return;
    const config = item.parsed.config;
    live.disarms = asList(config.triggers).map((trigger) =>
      armTrigger(this.#ctx, trigger, (description, fired) => {
        // After the store has finished the update that fired it (a device that reconnects
        // reports its status before its entities come back online).
        queueMicrotask(() => {
          if (live.disarms.length === 0) return;
          const vars = { trigger: fired };
          const why = whyConditionsFail(withVars(this.#ctx, vars), config.conditions);
          if (why !== undefined) {
            this.#log.debug(`${item.key}: triggered (${description}) but ${why}`);
            live.routine?.skip(description, why);
            return;
          }
          const origin = { kind: 'automation' as const, automationId: item.key };
          const result = live.routine?.start(origin, description, vars);
          if (result && !result.ok) live.routine?.skip(description, result.error.message);
        });
      }),
    );
  }

  #disarm(live: Live): void {
    for (const disarm of live.disarms) disarm();
    live.disarms = [];
  }

  #dispose(live: Live): void {
    this.#disarm(live);
    live.routine?.dispose();
    live.checklist?.dispose();
  }

  /**
   * Forget the ticks of checklists that are gone; a renamed file starts fresh. Not while a
   * checklist file doesn't load: it may only have a typo.
   */
  #pruneTicks(broken: Set<string>): void {
    if ([...broken].some((file) => file.startsWith(`${FOLDERS.checklist}/`))) return;
    for (const id of this.#ticks.checklists()) {
      if (!this.#live.has(`checklist.${id}`)) this.#ticks.remove(id);
    }
  }

  /** Bring every entity of a scene to its states, each entity's commands in order. */
  async #recall(item: Item, origin: CommandOrigin): Promise<CommandResult> {
    if (item.parsed.kind !== 'scene') {
      return { ok: false, error: { code: 'unsupported', message: 'Not a scene' } };
    }
    this.#log.info(`${item.key}: recalled (${origin.kind})`);
    const failures: string[] = [];
    const sceneOrigin: CommandOrigin = { kind: 'automation', automationId: item.key };
    await Promise.all(
      item.parsed.commands.map(async ([ref, commands]) => {
        const entityId = this.#resolve(ref);
        if (!entityId) {
          failures.push(`no entity "${ref}"`);
          return;
        }
        for (const command of commands) {
          const result = await this.#options.execute({ entityId, ...command }, sceneOrigin);
          if (!result.ok) {
            failures.push(`${ref}: ${result.error.message}`);
            return;
          }
        }
      }),
    );
    if (failures.length === 0) return { ok: true };
    this.#log.warn(`${item.key}: ${failures.join('; ')}`);
    return { ok: false, error: { code: 'device_error', message: failures.join('; ') } };
  }
}

const sameItem = (a: Item, b: Item | undefined) => a.json === b?.json && a.name === b.name;

/**
 * What the schema can't say about top-level steps: `id`s are unique, `after` names earlier steps
 * something can wait for, and `manual`, `id` and `after` aren't used inside other actions.
 */
function checkSteps(
  steps: Action[],
  problem: (index: number, key: string, message: string) => void,
): void {
  const seen = new Map<string, Action>();
  const nested = (node: unknown): string | undefined => {
    if (Array.isArray(node)) return node.map(nested).find(Boolean);
    if (!isPlainObject(node)) return undefined;
    // A time condition's `after` is a time of day, not a step's.
    const kind = actionKind(node);
    if (kind && kind !== 'condition') {
      const key = ['manual', 'id', 'after'].find((k) => Object.hasOwn(node, k));
      if (key) return key;
    }
    return inside(node);
  };
  const inside = (node: Record<string, unknown>) =>
    Object.entries(node)
      .filter(([key]) => key !== 'data' && key !== 'target')
      .map(([, value]) => nested(value))
      .find(Boolean);
  steps.forEach((step, index) => {
    const key = inside(step as unknown as Record<string, unknown>);
    if (key) {
      problem(index, 'alias', `"${key}" only works on top-level steps, not inside another action`);
    }
    for (const id of asList(step.after)) {
      const target = seen.get(id);
      if (!target) problem(index, 'after', `after: no earlier step has the id "${id}"`);
      else if (isOptionalStep(target)) {
        problem(index, 'after', `after: "${id}" is optional, so nothing can wait for it`);
      }
    }
    if (step.id === undefined) return;
    if (seen.has(step.id)) problem(index, 'id', `Another step already has the id "${step.id}"`);
    seen.set(step.id, step);
  });
}

/** Every help topic's file. */
function helpFiles(fs: DashboardFs, dir = HELP_DIR): string[] {
  return fs.list(dir).flatMap((name) => {
    const child = `${dir}/${name}`;
    if (name.startsWith('_')) return [];
    if (fs.isDir(child)) return helpFiles(fs, child);
    return /\.md$/i.test(name) ? [child] : [];
  });
}

/** Config files under a folder, without the pieces for `!include`. */
function yamlIn(fs: DashboardFs, dir: string): string[] {
  return fs.list(dir).flatMap((name) => {
    const child = `${dir}/${name}`;
    if (name.startsWith('_') || name.startsWith('.')) return [];
    if (fs.isDir(child)) return yamlIn(fs, child);
    return /\.ya?ml$/.test(name) ? [child] : [];
  });
}

/** `service-lock`, every item's key and the variables, pointing at the Enlighten device. */
function builtInAliases(keys: string[], others: Record<string, string>): Record<string, string> {
  const aliases: Record<string, string> = { 'service-lock': `${SYSTEM_DEVICE_ID}/service-lock` };
  for (const [alias, key] of Object.entries(others)) aliases[alias] = `${SYSTEM_DEVICE_ID}/${key}`;
  for (const key of keys) aliases[key] = `${SYSTEM_DEVICE_ID}/${key}`;
  return aliases;
}

/** The deepest object along a Zod issue's path, and the key in it, for a line number. */
function locateNode(
  raw: unknown,
  issuePath: (string | number)[],
): { node?: object; key?: string | number } {
  let node: unknown = raw;
  let found: { node?: object; key?: string | number } =
    isPlainObject(raw) || Array.isArray(raw) ? { node: raw as object } : {};
  for (const part of issuePath) {
    if (!(isPlainObject(node) || Array.isArray(node))) break;
    found = { node: node as object, key: part };
    node = (node as Record<string | number, unknown>)[part];
  }
  return found;
}

/**
 * Visit entity references, templates, device names and room ids in config as written. Rooms
 * are `room` (an item's, a target's) and the service lock's `rooms`, outside actions' `data`.
 */
function walk(
  node: unknown,
  onRef: (ref: string, node: object, key: string | number) => void,
  onTemplate: (text: string, node: object, key: string | number) => void,
  onDevice: (device: string, node: object, key: string | number) => void,
  onRoom: (room: string, node: object, key: string | number) => void = () => {},
  inData = false,
): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) => {
      if (typeof item === 'string' && item.includes('{{')) onTemplate(item, node, i);
      else walk(item, onRef, onTemplate, onDevice, onRoom, inData);
    });
    return;
  }
  if (!isPlainObject(node)) return;
  for (const [key, value] of Object.entries(node)) {
    // Notes are for people; `{{` in them is no template.
    if (key === 'notes') continue;
    if ((key === 'room' || key === 'rooms') && !inData && typeof value !== 'object') {
      if (typeof value === 'string' && !value.includes('{{')) onRoom(value, node, key);
    } else if ((key === 'room' || key === 'rooms') && !inData && Array.isArray(value)) {
      value.forEach((room, i) => typeof room === 'string' && onRoom(room, value, i));
    } else if (key === 'entity') {
      if (typeof value === 'string') onRef(value, node, key);
      else if (Array.isArray(value)) {
        value.forEach((ref, i) => typeof ref === 'string' && onRef(ref, value, i));
      }
    } else if (key === 'scene' && typeof value === 'string') {
      onRef(value, node, key);
    } else if (key === 'device' && node.trigger === 'device' && typeof value === 'string') {
      onDevice(value, node, key);
    } else if (key === 'entities' && isPlainObject(value)) {
      // A scene's entities.
      for (const ref of Object.keys(value)) onRef(ref, value, ref);
    } else if (key === 'allow' && Array.isArray(value)) {
      value.forEach((ref, i) => typeof ref === 'string' && onRef(ref, value, i));
    } else if (typeof value === 'string' && value.includes('{{')) {
      onTemplate(value, node, key);
    } else {
      walk(value, onRef, onTemplate, onDevice, onRoom, inData || key === 'data');
    }
  }
}

/** The room an item's file puts it in. */
function roomOf(item: Item): string | undefined {
  return (item.parsed.config as { room?: string }).room;
}
