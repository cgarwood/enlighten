/**
 * A Companion module in a process of its own.
 *
 * A 1.x module is a program that talks to its host over Node's IPC channel; the messages are
 * those of `@companion-module/base` 1.x. A 2.x module is a class, which `runner-v2.ts` runs and
 * makes speak the same messages, so from here on the two are alike.
 *
 * Module code is not ours and mostly not known to us. Node's permission model keeps it to reading
 * its own files (and the libraries we run it with), and it gets none of our environment, which may
 * hold passwords. The network can't be limited this way.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  FeedbackInstance,
  HostToModuleEventsV0,
  LogMessageMessage,
  ModuleToHostEventsV0,
  ParseVariablesInStringMessage,
  SaveConfigMessage,
  SetActionDefinitionsMessage,
  SetFeedbackDefinitionsMessage,
  SetStatusMessage,
  SetVariableDefinitionsMessage,
  SetVariableValuesMessage,
  UpdateFeedbackValuesMessage,
} from '@companion-module/base-v1/dist/host-api/api.js';
import { IpcWrapper } from '@companion-module/base-v1/dist/host-api/ipc-wrapper.js';
import type { ModuleRegisterMessage } from '@companion-module/base-v1/dist/host-api/versions.js';
import type { RawField } from './fields.ts';
import type { CompanionModule } from './manifest.ts';

export type ActionDefinition = SetActionDefinitionsMessage['actions'][number];
export type FeedbackDefinition = SetFeedbackDefinitionsMessage['feedbacks'][number];

/** What a module tells its host. */
export interface ModuleEvents {
  status(message: SetStatusMessage): void;
  log(message: LogMessageMessage): void;
  actions(definitions: ActionDefinition[]): void;
  feedbacks(definitions: FeedbackDefinition[]): void;
  variables(message: SetVariableDefinitionsMessage): void;
  variableValues(values: SetVariableValuesMessage['newValues']): void;
  feedbackValues(values: UpdateFeedbackValuesMessage['values']): void;
  /** It changed its own settings. What is given replaces all it had of that kind. */
  saved(settings: SaveConfigMessage): void;
  /** It wants something Enlighten doesn't do (yet). */
  unsupported(what: string): void;
  /** The process ended without being asked to. */
  exited(reason: string): void;
}

/** Who the module thinks is asking; Companion puts a button's id here. */
const CONTROL_ID = 'enlighten';
/** Longer than any module has upgrade scripts. New settings are always up to date. */
const NO_UPGRADES = 9_999;

const here = (file: string) => realpathSync(fileURLToPath(new URL(file, import.meta.url)));
/** The folder all packages are in, for those the runner loads. */
function packagesFolder(): string {
  const host = realpathSync(fileURLToPath(import.meta.resolve('@companion-module/host')));
  return host.slice(0, host.indexOf('node_modules') + 'node_modules'.length);
}

/** What Node needs, and nothing that could be a secret. */
const PASSED_ON = ['SystemRoot', 'windir', 'TZ', 'LANG', 'NODE_EXTRA_CA_CERTS'];

export class ModuleProcess {
  readonly #child: ChildProcess;
  readonly #ipc: IpcWrapper<HostToModuleEventsV0, ModuleToHostEventsV0>;
  readonly #registered = Promise.withResolvers<void>();
  /** Rejects when the process ends, so that nothing waits for an answer that can't come. */
  readonly #ended = Promise.withResolvers<never>();
  #stopping = false;
  #upgradeIndex: number | null = null;

  private constructor(module: CompanionModule, events: ModuleEvents, extraArgs: string[]) {
    const token = randomUUID();
    this.#ended.promise.catch(() => {});

    const readable = [
      module.dir,
      here('.'),
      here('../package.json'),
      // Our libraries, by the links in our own folder and where those lead.
      fileURLToPath(new URL('../node_modules', import.meta.url)),
      packagesFolder(),
    ];
    const wants = (permission: string) => module.permissions.includes(permission);
    const refused = module.permissions.filter(
      (p) => p !== 'worker-threads' && p !== 'insecure-algorithms',
    );
    if (refused.length > 0) {
      events.log({
        level: 'debug' as LogMessageMessage['level'],
        message: `The module asks for ${refused.join(', ')}, which it doesn't get; what needs it won't work`,
      });
    }

    const env: NodeJS.ProcessEnv = {
      CONNECTION_ID: module.id,
      VERIFICATION_TOKEN: token,
      MODULE_MANIFEST: path.join(module.dir, 'companion', 'manifest.json'),
      MODULE_ENTRY: module.entry,
    };
    for (const name of PASSED_ON) if (process.env[name]) env[name] = process.env[name];

    this.#child = fork(module.generation === 1 ? module.entry : here('./runner-v2.ts'), [], {
      cwd: module.dir,
      env,
      execArgv: [
        '--permission',
        ...readable.map((p) => `--allow-fs-read=${p}`),
        ...(wants('worker-threads') ? ['--allow-worker'] : []),
        ...(wants('insecure-algorithms') ? ['--openssl-legacy-provider'] : []),
        '--require',
        here('./exit-with-parent.cjs'),
        ...extraArgs,
      ],
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });

    // Each handler answers with a promise because the wrapper waits for one.
    const tell =
      <T>(handle: (message: T) => void) =>
      async (message: T): Promise<void> =>
        handle(message);
    const handlers = {
      register: async (message: ModuleRegisterMessage) => {
        if (message.verificationToken !== token) throw new Error('Wrong token');
        this.#registered.resolve();
      },
      'set-status': tell((m: SetStatusMessage) => events.status(m)),
      'log-message': tell((m: LogMessageMessage) => events.log(m)),
      setActionDefinitions: tell((m: SetActionDefinitionsMessage) => events.actions(m.actions)),
      setFeedbackDefinitions: tell((m: SetFeedbackDefinitionsMessage) =>
        events.feedbacks(m.feedbacks),
      ),
      setVariableDefinitions: tell((m: SetVariableDefinitionsMessage) => events.variables(m)),
      setVariableValues: tell((m: SetVariableValuesMessage) => events.variableValues(m.newValues)),
      updateFeedbackValues: tell((m: UpdateFeedbackValuesMessage) =>
        events.feedbackValues(m.values),
      ),
      setPresetDefinitions: async () => {},
      saveConfig: tell((m: SaveConfigMessage) => events.saved(m)),
      'send-osc': tell(() => events.unsupported('send OSC through Companion')),
      // Companion's variables don't exist here: text stays as written.
      parseVariablesInString: async (m: ParseVariablesInStringMessage) => ({
        text: m.text,
        variableIds: [],
      }),
      upgradedItems: async () => {},
      recordAction: async () => {},
      setCustomVariable: tell(() => events.unsupported('set a Companion variable')),
      sharedUdpSocketJoin: async () => {
        events.unsupported('share a UDP port');
        throw new Error('Not supported by Enlighten');
      },
      sharedUdpSocketLeave: async () => {},
      sharedUdpSocketSend: async () => {},
    } satisfies Record<
      keyof ModuleToHostEventsV0 | 'register',
      (message: never) => Promise<unknown>
    >;
    this.#ipc = new IpcWrapper(
      // The library's own handler types don't survive our compiler settings.
      handlers as never,
      (message) => {
        if (this.#child.connected) this.#child.send(message);
      },
      5_000,
    );
    this.#child.on('message', (message) => this.#ipc.receivedMessage(message as never));
    const end = (reason: string) => {
      this.#ended.reject(new Error(reason));
      if (!this.#stopping) events.exited(reason);
      this.#stopping = true;
    };
    this.#child.on('error', (error) => end(`The module could not run: ${error.message}`));
    this.#child.once('exit', (code, signal) =>
      end(`The module stopped (${signal ? `signal ${signal}` : `code ${code}`})`),
    );
  }

  /** Start the module's process. It does nothing with any equipment until `init`. */
  static async start(
    module: CompanionModule,
    events: ModuleEvents,
    extraArgs: string[] = [],
  ): Promise<ModuleProcess> {
    const started = new ModuleProcess(module, events, extraArgs);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The module did not start in time')), 10_000);
    });
    try {
      await Promise.race([started.#registered.promise, started.#ended.promise, late]);
      return started;
    } catch (error) {
      started.kill();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  #answer<T>(call: Promise<T>): Promise<T> {
    return Promise.race([call, this.#ended.promise]);
  }

  async fields(): Promise<RawField[]> {
    const { fields } = await this.#answer(this.#ipc.sendWithCb('getConfigFields', {}));
    return fields as RawField[];
  }

  async init(config: unknown, secrets: unknown): Promise<void> {
    const result = await this.#answer(
      this.#ipc.sendWithCb(
        'init',
        {
          label: 'enlighten',
          // Never true: on a first start a module ignores the settings it is given and uses its
          // defaults, which can be the address of somebody's equipment.
          isFirstInit: false,
          config,
          secrets,
          lastUpgradeIndex: NO_UPGRADES,
          feedbacks: {},
          actions: {},
        },
        undefined,
        10_000,
      ),
    );
    this.#upgradeIndex = result.newUpgradeIndex;
  }

  /** Run an action. Throws the module's reason if it failed; API before 1.12 or so gives none. */
  async run(actionId: string, options: Record<string, unknown>): Promise<void> {
    const result = await this.#answer(
      this.#ipc.sendWithCb('executeAction', {
        action: {
          id: randomUUID(),
          controlId: CONTROL_ID,
          actionId,
          options: options as never,
          upgradeIndex: this.#upgradeIndex,
          disabled: false,
        },
        surfaceId: undefined,
      }),
    );
    if (result && !result.success) {
      throw new Error(result.errorMessage || 'The module could not do it');
    }
  }

  /** Start, change or (with null) stop watching feedbacks, by our own ids. */
  async watch(
    feedbacks: Record<string, { feedbackId: string; options: Record<string, unknown> } | null>,
  ): Promise<void> {
    const instances: Record<string, FeedbackInstance | null> = {};
    for (const [id, feedback] of Object.entries(feedbacks)) {
      instances[id] = feedback && {
        id,
        controlId: CONTROL_ID,
        feedbackId: feedback.feedbackId,
        options: feedback.options as never,
        isInverted: false,
        upgradeIndex: this.#upgradeIndex,
        disabled: false,
      };
    }
    await this.#answer(this.#ipc.sendWithCb('updateFeedbacks', { feedbacks: instances }));
  }

  /** Let the module disconnect, then end its process whether it managed to or not. */
  async stop(): Promise<void> {
    if (this.#stopping) return this.kill();
    this.#stopping = true;
    await this.#answer(this.#ipc.sendWithCb('destroy', {}, undefined, 2_000)).catch(() => {});
    this.kill();
  }

  kill(): void {
    this.#stopping = true;
    this.#child.kill('SIGKILL');
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }
}
