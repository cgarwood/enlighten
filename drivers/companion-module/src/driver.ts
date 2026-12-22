/**
 * The driver for a Companion module.
 *
 * A module offers actions, feedbacks and variables without saying what they mean, so there are no
 * faders or power buttons here: one entity runs any action by name, and lists what there is through
 * `browse`; variables and chosen feedbacks are sensors.
 */
import {
  DeviceStatuses,
  DriverError,
  parseFeedbacks,
  type BrowseItem,
  type BrowseOption,
  type BrowseResult,
  type ConfigWithSecrets,
  type DeviceStatus,
  type DeviceConfig,
  type DeviceSecrets,
  type Driver,
  type DriverContext,
  type DriverInstance,
  type LocalBrowseRequest,
  type LocalCommand,
  type LocalEntityDefinition,
  type LogLevel,
  type WatchedFeedback,
} from '@enlighten/core';
import {
  FEEDBACKS_FIELD,
  VARIABLES_FIELD,
  changedSettings,
  describeChoices,
  moduleSettings,
  resolveOptions,
  settingsForm,
  type RawField,
} from './fields.ts';
import { driverManifest, type CompanionModule } from './manifest.ts';
import {
  ModuleProcess,
  type ActionDefinition,
  type FeedbackDefinition,
  type ModuleEvents,
} from './process.ts';
import { variableFilter } from './watched.ts';

const MODULE_KEY = 'module';
/** Every variable is an entity all panels hear about; some modules have thousands. */
const MAX_VARIABLES = 200;
/** Modules report in bursts; gather them. */
const FLUSH_MS = 50;

type Scalar = string | number | boolean | null;

function scalar(value: unknown): Scalar {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  return JSON.stringify(value) ?? null;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** `extraArgs` go to the module's Node process, for tests. */
export function moduleDriver(module: CompanionModule, extraArgs: string[] = []): Driver {
  return {
    manifest: driverManifest(module),
    create: (ctx) => new ModuleDevice(ctx, module, extraArgs),
  };
}

class ModuleDevice implements DriverInstance {
  readonly #ctx: DriverContext;
  readonly #module: CompanionModule;
  readonly #extraArgs: string[];

  #process: ModuleProcess | undefined;
  /** The module's settings form, and its settings as they are saved now. */
  #fields: RawField[] = [];
  #settings: ConfigWithSecrets = { config: {}, secrets: {} };
  #actions = new Map<string, ActionDefinition>();
  #feedbacks = new Map<string, FeedbackDefinition>();
  #variables = new Map<string, string>();
  #values = new Map<string, Scalar>();
  #feedbackValues = new Map<string, unknown>();
  #wantsVariable: (id: string) => boolean = () => false;
  #watched: WatchedFeedback[] = [];
  /** What the module was last told to watch, as JSON by name. */
  #watching = new Map<string, string>();
  #flushTimer: NodeJS.Timeout | undefined;
  #declared = '';
  #warned = new Set<string>();

  constructor(ctx: DriverContext, module: CompanionModule, extraArgs: string[]) {
    this.#ctx = ctx;
    this.#module = module;
    this.#extraArgs = extraArgs;
  }

  async getConfigFields() {
    if (this.#process) return settingsForm(await this.#process.fields());
    // Only started, never initialised, so it doesn't contact anything.
    const asked = await this.#start(() => false);
    try {
      return settingsForm(await asked.fields());
    } finally {
      asked.kill();
    }
  }

  async init(config: DeviceConfig, secrets: DeviceSecrets): Promise<void> {
    this.#reset();
    this.#settings = { config: { ...config }, secrets: { ...secrets } };
    this.#wantsVariable = variableFilter(String(config[VARIABLES_FIELD] ?? '*'));
    try {
      this.#watched = parseFeedbacks(String(config[FEEDBACKS_FIELD] ?? ''));
    } catch (error) {
      this.#ctx.updateStatus('bad_config');
      throw error;
    }

    const started: ModuleProcess = await this.#start(() => this.#process === started);
    this.#process = started;
    this.#fields = await started.fields();
    const settings = moduleSettings(this.#fields, config, secrets);
    await started.init(settings.config, settings.secrets);
    this.#flush();
  }

  async destroy(): Promise<void> {
    clearTimeout(this.#flushTimer);
    this.#flushTimer = undefined;
    const stopped = this.#process;
    this.#process = undefined;
    await stopped?.stop();
  }

  async handleCommand(command: LocalCommand): Promise<void> {
    if (command.capability !== 'module') {
      throw new DriverError('unsupported', 'Use module.run to run an action');
    }
    const { action: id, options = {} } = command.params;
    const action = this.#actions.get(id);
    if (!action) {
      throw new DriverError('invalid_params', `The module has no action “${id}”`);
    }
    let resolved: Record<string, unknown>;
    try {
      resolved = resolveOptions(action.options as RawField[], options);
    } catch (error) {
      throw new DriverError('invalid_params', messageOf(error));
    }
    if (!this.#process) throw new DriverError('unavailable', 'The module is not running');
    try {
      await this.#process.run(id, resolved);
    } catch (error) {
      throw new DriverError('device_error', messageOf(error));
    }
  }

  async handleBrowse({ path }: LocalBrowseRequest): Promise<BrowseResult> {
    const slash = path?.indexOf('/') ?? -1;
    const section = path === null || slash < 0 ? path : path.slice(0, slash);
    const id = path !== null && slash >= 0 ? path.slice(slash + 1) : undefined;
    // Those that only describe how a button looks can't be watched.
    const watchable = [...this.#feedbacks].filter(([, { type }]) => type !== 'advanced');
    const lists = { actions: this.#actions, feedbacks: new Map(watchable) };

    if (section === null) {
      const folder = (path: string, label: string, count: number): BrowseItem => ({
        path,
        label,
        detail: String(count),
        folder: true,
      });
      return {
        path: null,
        title: this.#module.name,
        items: [
          folder('actions', 'Actions', this.#actions.size),
          folder('feedbacks', 'Feedbacks', lists.feedbacks.size),
          folder('variables', 'Variables', this.#variables.size),
        ],
      };
    }
    if (section === 'variables' && id === undefined) {
      return {
        path,
        title: 'Variables',
        parent: null,
        items: [...this.#variables].slice(0, 5_000).map(([variable, name]) => ({
          path: `variables/${variable}`.slice(0, 1_000),
          label: variable.slice(0, 500),
          detail: name.slice(0, 500),
        })),
      };
    }
    if (section === 'actions' || section === 'feedbacks') {
      if (id === undefined) {
        return {
          path,
          title: section === 'actions' ? 'Actions' : 'Feedbacks',
          parent: null,
          items: [...lists[section].values()].map((definition) => ({
            path: `${section}/${definition.id}`,
            label: definition.id.slice(0, 500),
            detail: String(definition.name).slice(0, 500),
            folder: true,
          })),
        };
      }
      const definition = lists[section].get(id);
      if (definition) {
        return {
          path,
          title: String(definition.name).slice(0, 500),
          parent: section,
          items: (definition.options as RawField[])
            .filter((field) => field.type !== 'static-text')
            .map((field) => ({
              path: `${path}/${field.id}`,
              label: field.id,
              detail: describeOption(field),
              option: optionOf(field),
            })),
        };
      }
    }
    throw new DriverError('not_found', 'The module no longer has that');
  }

  #reset(): void {
    this.#actions.clear();
    this.#feedbacks.clear();
    this.#variables.clear();
    this.#values.clear();
    this.#feedbackValues.clear();
    this.#watching.clear();
    this.#warned.clear();
    this.#declared = '';
  }

  /** Start the module. Its reports count only while `current` says it is the one in use. */
  #start(current: () => boolean): Promise<ModuleProcess> {
    const events: ModuleEvents = {
      status: ({ status, message }) => {
        if (!current() || !status) return;
        const known = (DeviceStatuses as readonly string[]).includes(status);
        this.#ctx.updateStatus(
          (known ? status : 'unknown_warning') as Exclude<DeviceStatus, 'disabled'>,
          message ?? undefined,
        );
      },
      log: ({ level, message }) => {
        const known = ['debug', 'info', 'warn', 'error'].includes(level);
        this.#ctx.log(known ? (level as LogLevel) : 'debug', String(message));
      },
      actions: (definitions) => {
        this.#actions = new Map(definitions.map((d) => [d.id, d]));
      },
      feedbacks: (definitions) => {
        this.#feedbacks = new Map(definitions.map((d) => [d.id, d]));
        this.#scheduleFlush();
      },
      variables: ({ variables, newValues }) => {
        this.#variables = new Map(variables.map((v) => [v.id, String(v.name || v.id)]));
        for (const { id, value } of newValues ?? []) this.#values.set(id, scalar(value));
        this.#scheduleFlush();
      },
      variableValues: (values) => {
        for (const { id, value } of values) this.#values.set(id, scalar(value));
        this.#scheduleFlush();
      },
      feedbackValues: (values) => {
        for (const { id, value } of values) this.#feedbackValues.set(id, value);
        this.#scheduleFlush();
      },
      saved: (given) => {
        if (current()) this.#save(given);
      },
      unsupported: (what) =>
        this.#warnOnce(what, `The module wants to ${what}, which Enlighten doesn't support yet`),
      exited: (reason) => {
        if (current()) this.#ctx.connectionLost(reason);
      },
    };
    return ModuleProcess.start(this.#module, events, this.#extraArgs);
  }

  /** Keep settings the module changed by itself, so that it has them the next time it starts. */
  #save(given: { config?: unknown; secrets?: unknown }): void {
    const { config, secrets, refused } = changedSettings(this.#fields, given, this.#settings);
    if (refused.length > 0) {
      this.#warnOnce(
        `refused ${refused.join()}`,
        `The module saved settings its own form doesn't allow, which stay as they were: ${refused.join(', ')}`,
      );
    }
    if (Object.keys(config).length + Object.keys(secrets).length === 0) return;
    Object.assign(this.#settings.config, config);
    Object.assign(this.#settings.secrets, secrets);
    this.#ctx.saveConfig(config, secrets);
  }

  #warnOnce(key: string, message: string): void {
    if (this.#warned.has(key)) return;
    this.#warned.add(key);
    this.#ctx.log('warn', message);
  }

  #scheduleFlush(): void {
    if (!this.#process) return;
    this.#flushTimer ??= setTimeout(() => this.#flush(), FLUSH_MS);
  }

  /** Bring entities, watched feedbacks and state in line with what the module last said. */
  #flush(): void {
    clearTimeout(this.#flushTimer);
    this.#flushTimer = undefined;

    const entities: LocalEntityDefinition[] = [
      { key: MODULE_KEY, name: this.#module.name, capabilities: { module: {}, browse: {} } },
    ];
    const states = new Map<string, Scalar>();
    const keys = new Set([MODULE_KEY]);

    const wanted = [...this.#variables].filter(([id]) => this.#wantsVariable(id));
    if (wanted.length > MAX_VARIABLES) {
      this.#warnOnce(
        'variables',
        `Showing ${MAX_VARIABLES} of ${wanted.length} variables; name the ones you need under “Variables to show”`,
      );
    }
    for (const [id, name] of wanted.slice(0, MAX_VARIABLES)) {
      const base = `var.${id.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`;
      let key = base;
      for (let n = 2; keys.has(key); n++) key = `${base}-${n}`;
      keys.add(key);
      entities.push({ key, name, capabilities: { sensor: {} } });
      states.set(key, this.#values.get(id) ?? null);
    }

    const changes: Parameters<ModuleProcess['watch']>[0] = {};
    const problems = new Map<string, string>();
    for (const watched of this.#watched) {
      const key = `feedback.${watched.name}`;
      entities.push({ key, name: watched.name, capabilities: { sensor: {} } });
      let options: Record<string, unknown> | undefined;
      try {
        options = this.#feedbackOptions(watched);
      } catch (error) {
        problems.set(key, messageOf(error));
      }
      const now = options ? JSON.stringify(options) : undefined;
      if (now !== this.#watching.get(watched.name)) {
        changes[watched.name] = options ? { feedbackId: watched.feedbackId, options } : null;
        this.#feedbackValues.delete(watched.name);
        if (now === undefined) this.#watching.delete(watched.name);
        else this.#watching.set(watched.name, now);
      }
      states.set(key, scalar(this.#feedbackValues.get(watched.name)));
    }

    const declared = JSON.stringify(entities);
    if (declared !== this.#declared) {
      this.#declared = declared;
      this.#ctx.setEntities(entities);
    }
    for (const [key, value] of states) this.#ctx.updateState(key, 'sensor', { value });
    for (const { name } of this.#watched) {
      const reason = problems.get(`feedback.${name}`);
      this.#ctx.setEntityAvailability(
        `feedback.${name}`,
        reason === undefined ? { online: true } : { online: false, reason },
      );
    }
    if (Object.keys(changes).length > 0) {
      this.#process?.watch(changes).catch((error: unknown) => {
        this.#ctx.log('warn', `Watching feedbacks failed: ${messageOf(error)}`);
      });
    }
  }

  #feedbackOptions({ feedbackId, options }: WatchedFeedback): Record<string, unknown> {
    const definition = this.#feedbacks.get(feedbackId);
    if (!definition) throw new Error(`The module has no feedback “${feedbackId}”`);
    if (definition.type === 'advanced') {
      throw new Error(`“${feedbackId}” only describes how a button looks`);
    }
    return resolveOptions(definition.options as RawField[], options);
  }
}

const OPTION_TYPES: Record<string, BrowseOption['type']> = {
  textinput: 'text',
  'secret-text': 'text',
  number: 'number',
  checkbox: 'checkbox',
  dropdown: 'dropdown',
  multidropdown: 'multidropdown',
};

/** An option for the editors. Modules are loose with types, so nothing is passed on unchecked. */
function optionOf(field: RawField): BrowseOption {
  const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
  return {
    type: OPTION_TYPES[field.type] ?? 'other',
    label: String(field.label ?? field.id).slice(0, 500),
    ...(field.default === undefined ? {} : { default: field.default }),
    ...(finite(field.min) ? { min: field.min } : {}),
    ...(finite(field.max) ? { max: field.max } : {}),
    ...(field.choices
      ? {
          choices: field.choices.slice(0, 5_000).map(({ id, label }) => ({
            id: typeof id === 'number' ? id : String(id),
            label: String(label).slice(0, 500),
          })),
        }
      : {}),
    ...(field.allowCustom ? { custom: true } : {}),
  };
}

/** "Source: 1 (Camera 1), 2 (Camera 2). Default: 1" */
function describeOption(field: RawField): string {
  const what =
    describeChoices(field) ||
    (field.type === 'number' && field.min !== undefined
      ? `number from ${field.min} to ${field.max}`
      : field.type === 'checkbox'
        ? 'true or false'
        : field.type === 'textinput'
          ? 'text'
          : field.type);
  const fallback = field.default === undefined ? '' : `. Default: ${JSON.stringify(field.default)}`;
  const label = `${field.label ?? field.id}: `;
  return (label + what).slice(0, 500 - fallback.length) + fallback.slice(0, 400);
}
