/**
 * Obsidian ONYX driver.
 *
 * Talks telnet to either of ONYX's two servers, whichever the admin points it at:
 *
 * - **ONYX Manager** (usually port 2323) takes the cuelist commands and also answers queries:
 *   `QLList` (cuelists and names), `QLActive` (which are active) and `IsMxRun` (whether ONYX
 *   is running). The driver polls those, so panels follow the console.
 * - **ONYX itself** (4.10 and later, port set in ONYX) takes the same commands but answers no
 *   queries, so the driver can only show what it last asked for.
 *
 * It tells them apart on connect: Manager greets with a banner naming itself and answers
 * `QLList`; ONYX's own server does neither.
 *
 * Manager lists a cuelist as active only once its fade-in has finished, and as inactive only
 * once its fade-out has. A panel would wait that long for confirmation, longer than it waits
 * for any command. So after a go or release the driver reports what was asked for straight
 * away and holds it (a "hold") until `QLActive` agrees or the configured fade allowance runs
 * out, whichever comes first; at that point what Manager reports wins.
 *
 * Entities:
 * - `cuelist-<n>`: switch (on = go, off = release, state = active), level (0-255 fader, not
 *   readable, so the last level sent), transport with next (go: next cue) and previous
 *   (pause/back).
 * - `release-all`, `release-all-dimmer-first`, `release-all-and-overrides`,
 *   `release-overrides`, `clear-programmer`: triggers.
 * - `onyx` (Manager only): status, whether ONYX is running.
 *
 * Protocol details and their sources are in protocol.ts.
 */
import { Socket } from 'node:net';
import {
  DriverError,
  defineDriver,
  type DeviceConfig,
  type DriverContext,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import { manifest } from './manifest.ts';
import {
  DEFAULT_PORT,
  ReplyParser,
  commands,
  isError,
  managerVersion,
  parseActiveReply,
  parseCuelistSpec,
  parseListReply,
  parseYesNo,
  replyText,
  type Reply,
} from './protocol.ts';

export interface OnyxTimings {
  connectTimeoutMs: number;
  /** How long to wait for Manager's welcome banner after connecting. */
  bannerMs: number;
  /** How long to wait for Manager to answer one command or query. */
  replyTimeoutMs: number;
  /** Close a data reply that never sent its "." after this much silence. */
  quietMs: number;
  /** Poll interval while a hold is running. */
  fastPollMs: number;
  /** Re-read the cuelist list (names, new cuelists) this often. */
  listEveryMs: number;
  /** Ask whether ONYX is running this often. */
  runningEveryMs: number;
  /** Overrides the config's poll interval (tests). */
  pollMs?: number;
  /** Overrides the config's fade allowance (tests). */
  fadeMs?: number;
  /** Treat Manager as gone after this long without a reply; default 3 polls, at least 10 s. */
  staleMs?: number;
}

const DEFAULT_TIMINGS: OnyxTimings = {
  connectTimeoutMs: 10_000,
  bannerMs: 1_500,
  replyTimeoutMs: 1_500,
  quietMs: 150,
  fastPollMs: 300,
  listEveryMs: 30_000,
  runningEveryMs: 5_000,
};

type Server = 'manager' | 'onyx';

const cuelistKey = (n: number) => `cuelist-${n}`;
const CUELIST_KEY = /^cuelist-(\d+)$/;
const STATUS_KEY = 'onyx';

interface GlobalTrigger {
  key: string;
  name: string;
  line: string;
  /** Whether it releases every cuelist. */
  releasesAll: boolean;
}

const TRIGGERS: GlobalTrigger[] = [
  {
    key: 'release-all',
    name: 'Release all cuelists',
    line: commands.releaseAll,
    releasesAll: true,
  },
  {
    key: 'release-all-dimmer-first',
    name: 'Release all cuelists, dimmers first',
    line: commands.releaseAllDimmerFirst,
    releasesAll: true,
  },
  {
    key: 'release-all-and-overrides',
    name: 'Release all cuelists and overrides',
    line: commands.releaseAllAndOverrides,
    releasesAll: true,
  },
  {
    key: 'release-overrides',
    name: 'Release overrides',
    line: commands.releaseOverrides,
    releasesAll: false,
  },
  {
    key: 'clear-programmer',
    name: 'Clear programmer',
    line: commands.clearProgrammer,
    releasesAll: false,
  },
];
const TRIGGER_BY_KEY = new Map(TRIGGERS.map((t) => [t.key, t]));

interface Hold {
  on: boolean;
  until: number;
}

interface Request {
  line: string;
  resolve: (reply: Reply | undefined) => void;
}

/** Create the driver; tests pass shorter timings. */
export function createOnyxDriver(timings: Partial<OnyxTimings> = {}) {
  const t = { ...DEFAULT_TIMINGS, ...timings };

  return defineDriver({
    manifest,
    create(ctx: DriverContext) {
      let socket: Socket | undefined;
      let parser = new ReplyParser();
      let server: Server = 'onyx';
      let alive = false;

      let host = '';
      let port = DEFAULT_PORT;
      let pollMs = 1000;
      let fadeMs = 10_000;
      /** Cuelists named in config (number → config name); empty means all Manager lists. */
      let spec = new Map<number, string | undefined>();
      /** Cuelists Manager lists, number → name. */
      let listed = new Map<number, string>();
      let active = new Set<number>();
      const holds = new Map<number, Hold>();
      const levels = new Map<number, number>();
      let onyxRunning: boolean | undefined;

      let published = '';
      let shown: number[] = [];

      // Requests to Manager go one at a time: its replies carry no id.
      const queue: Request[] = [];
      let inFlight: (Request & { timer: NodeJS.Timeout }) | undefined;
      let lastReply = 0;
      let quietTimer: NodeJS.Timeout | undefined;
      let pollTimer: NodeJS.Timeout | undefined;
      let nextListAt = 0;
      let nextRunningAt = 0;
      let onUnsolicited: ((reply: Reply) => void) | undefined;

      // --- entities and state ------------------------------------------------------------

      const cuelistNumbers = (): number[] => {
        const numbers = spec.size > 0 ? [...spec.keys()] : [...listed.keys()];
        return numbers.sort((a, b) => a - b);
      };

      const nameOf = (n: number) => spec.get(n) || listed.get(n) || `Cuelist ${n}`;

      const isOn = (n: number) => holds.get(n)?.on ?? active.has(n);

      const publishEntities = () => {
        shown = cuelistNumbers();
        const entities: LocalEntityDefinition[] = shown.map((n) => ({
          key: cuelistKey(n),
          name: nameOf(n),
          capabilities: {
            switch: {},
            level: {},
            transport: { actions: ['next', 'previous'] },
          },
        }));
        for (const trigger of TRIGGERS) {
          entities.push({ key: trigger.key, name: trigger.name, capabilities: { trigger: {} } });
        }
        if (server === 'manager') {
          entities.push({ key: STATUS_KEY, name: 'ONYX', capabilities: { status: {} } });
        }
        const json = JSON.stringify(entities);
        if (json === published) return;
        published = json;
        ctx.setEntities(entities);
        publishAll();
      };

      const publishCuelist = (n: number) => {
        const key = cuelistKey(n);
        const on = isOn(n);
        ctx.updateState(key, 'switch', { on });
        ctx.updateState(key, 'transport', { state: on ? 'playing' : 'stopped' });
        const level = levels.get(n);
        if (level !== undefined) ctx.updateState(key, 'level', { value: level / 255 });
      };

      const publishRunning = () => {
        if (server !== 'manager') return;
        ctx.updateState(
          STATUS_KEY,
          'status',
          onyxRunning === undefined
            ? { value: 'Unknown', severity: 'warning' }
            : onyxRunning
              ? { value: 'Running', severity: 'ok' }
              : { value: 'Not running', severity: 'error' },
        );
        const availability =
          onyxRunning === false
            ? { online: false, reason: 'ONYX is not running' }
            : { online: true };
        for (const n of shown) ctx.setEntityAvailability(cuelistKey(n), availability);
        for (const trigger of TRIGGERS) ctx.setEntityAvailability(trigger.key, availability);
      };

      const publishAll = () => {
        for (const n of shown) publishCuelist(n);
        publishRunning();
      };

      const hold = (n: number, on: boolean) => {
        // ONYX's own server never reports, so what was asked for is all there is to show.
        const until = server === 'manager' ? Date.now() + fadeMs : Number.POSITIVE_INFINITY;
        holds.set(n, { on, until });
      };

      /** Drop holds that Manager now agrees with, or whose allowance has run out. */
      const settleHolds = () => {
        const now = Date.now();
        for (const [n, h] of holds) {
          if (active.has(n) === h.on) {
            holds.delete(n);
          } else if (now > h.until) {
            holds.delete(n);
            ctx.log(
              'info',
              `Cuelist ${n} was ${h.on ? 'started' : 'released'}, but ONYX Manager still shows it ${active.has(n) ? 'active' : 'inactive'} after ${fadeMs / 1000} s`,
            );
          }
        }
      };

      // --- connection --------------------------------------------------------------------

      const write = (line: string): Promise<void> =>
        new Promise((resolve, reject) => {
          const s = socket;
          if (!s || s.destroyed) {
            reject(new DriverError('unavailable', 'Not connected to ONYX'));
            return;
          }
          s.write(`${line}\r\n`, (error) =>
            error
              ? reject(new DriverError('unavailable', `Could not send: ${error.message}`))
              : resolve(),
          );
        });

      const pump = () => {
        if (inFlight || !alive) return;
        const next = queue.shift();
        if (!next) return;
        const timer = setTimeout(() => {
          if (inFlight?.timer !== timer) return;
          inFlight = undefined;
          // Whatever half-reply is buffered belongs to the request that gave up.
          parser.flush();
          next.resolve(undefined);
          pump();
        }, t.replyTimeoutMs);
        inFlight = { ...next, timer };
        write(next.line).catch(() => {
          if (inFlight?.timer !== timer) return;
          clearTimeout(timer);
          inFlight = undefined;
          next.resolve(undefined);
          pump();
        });
      };

      /** Send a line to Manager and wait for its reply; undefined if none came in time. */
      const request = (line: string, urgent = false): Promise<Reply | undefined> =>
        new Promise((resolve) => {
          if (!alive) {
            resolve(undefined);
            return;
          }
          const r = { line, resolve };
          if (urgent) queue.unshift(r);
          else queue.push(r);
          pump();
        });

      const onReply = (reply: Reply) => {
        lastReply = Date.now();
        // Manager's banner is never the answer to a request, even if it arrives late.
        const version = managerVersion(reply);
        if (version !== undefined) {
          ctx.log('info', `ONYX Manager ${version}`);
          server = 'manager';
          onUnsolicited?.(reply);
          return;
        }
        const current = inFlight;
        if (current) {
          clearTimeout(current.timer);
          inFlight = undefined;
          current.resolve(reply);
          pump();
          return;
        }
        ctx.log('debug', `ONYX said: ${replyText(reply)}`);
        onUnsolicited?.(reply);
      };

      const onData = (chunk: Buffer) => {
        for (const reply of parser.push(chunk.toString('latin1'))) onReply(reply);
        clearTimeout(quietTimer);
        quietTimer = undefined;
        if (parser.open) {
          quietTimer = setTimeout(() => {
            quietTimer = undefined;
            for (const reply of parser.flush()) onReply(reply);
          }, t.quietMs);
        }
      };

      /** Send a command; with Manager, wait for it to accept. */
      const send = async (line: string) => {
        if (!alive) throw new DriverError('unavailable', 'Not connected to ONYX');
        if (server === 'onyx') {
          await write(line);
          return;
        }
        const reply = await request(line, true);
        if (!reply) throw new DriverError('timeout', `ONYX Manager did not answer "${line}"`);
        if (isError(reply)) {
          throw new DriverError(
            'device_error',
            `ONYX Manager refused "${line}": ${replyText(reply)}`,
          );
        }
      };

      // --- polling (Manager only) --------------------------------------------------------

      const refreshList = async () => {
        const reply = await request(commands.listCuelists);
        const list = reply && parseListReply(reply);
        if (!list) return;
        listed = new Map(list.map((c) => [c.number, c.name]));
        publishEntities();
      };

      const refreshRunning = async () => {
        const reply = await request(commands.isOnyxRunning);
        const running = reply && parseYesNo(reply);
        if (running === undefined || running === onyxRunning) return;
        const wasStopped = onyxRunning === false;
        onyxRunning = running;
        ctx.log('info', running ? 'ONYX is running' : 'ONYX is not running');
        publishRunning();
        // A restarted ONYX may have loaded another show.
        if (running && wasStopped) nextListAt = 0;
      };

      const refreshActive = async () => {
        const reply = await request(commands.activeCuelists);
        const now = reply && parseActiveReply(reply);
        if (!now) return;
        active = now;
        // A cuelist we don't know about yet: the show changed, or one was added.
        if (spec.size === 0 && [...active].some((n) => !listed.has(n))) nextListAt = 0;
        settleHolds();
        for (const n of shown) publishCuelist(n);
      };

      const poll = async () => {
        pollTimer = undefined;
        if (!alive) return;
        const now = Date.now();
        if (now >= nextListAt) {
          nextListAt = now + t.listEveryMs;
          await refreshList();
        }
        if (alive && now >= nextRunningAt) {
          nextRunningAt = now + t.runningEveryMs;
          await refreshRunning();
        }
        if (alive) await refreshActive();
        if (!alive) return;
        const staleMs = t.staleMs ?? Math.max(3 * pollMs, 10_000);
        if (Date.now() - lastReply > staleMs) {
          teardown();
          ctx.connectionLost('ONYX Manager stopped answering');
          return;
        }
        pollTimer = setTimeout(() => void poll(), holds.size > 0 ? t.fastPollMs : pollMs);
      };

      /** Poll soon, to confirm a command sooner. */
      const pollSoon = () => {
        if (server !== 'manager' || !alive || !pollTimer) return;
        clearTimeout(pollTimer);
        pollTimer = setTimeout(() => void poll(), t.fastPollMs);
      };

      const teardown = () => {
        alive = false;
        clearTimeout(pollTimer);
        clearTimeout(quietTimer);
        pollTimer = quietTimer = undefined;
        onUnsolicited = undefined;
        if (inFlight) {
          clearTimeout(inFlight.timer);
          inFlight.resolve(undefined);
          inFlight = undefined;
        }
        for (const r of queue.splice(0)) r.resolve(undefined);
        socket?.removeAllListeners();
        socket?.destroy();
        socket = undefined;
      };

      // --- commands ----------------------------------------------------------------------

      const goCuelist = async (n: number) => {
        await send(commands.go(n));
        if (!isOn(n)) hold(n, true);
        publishCuelist(n);
        pollSoon();
      };

      const releaseCuelist = async (n: number) => {
        await send(commands.release(n));
        hold(n, false);
        publishCuelist(n);
        pollSoon();
      };

      const cuelistCommand = async (n: number, command: LocalCommand) => {
        switch (command.capability) {
          case 'switch': {
            const on = command.action === 'toggle' ? !isOn(n) : command.params.on;
            if (!on) return releaseCuelist(n);
            // A go on an active cuelist would step to its next cue, which "on" doesn't mean.
            if (isOn(n)) {
              publishCuelist(n);
              return;
            }
            return goCuelist(n);
          }
          case 'transport':
            switch (command.action) {
              case 'next':
                return goCuelist(n);
              case 'play':
                return isOn(n) ? publishCuelist(n) : goCuelist(n);
              case 'stop':
                return releaseCuelist(n);
              case 'pause':
              case 'previous':
                await send(commands.pause(n));
                pollSoon();
                return;
            }
            return;
          case 'level': {
            const level = Math.round(command.params.value * 255);
            await send(commands.level(n, level));
            // Neither server can read a level back: show the one sent.
            levels.set(n, level);
            publishCuelist(n);
            return;
          }
          default:
            throw new DriverError('unsupported', `A cuelist has no ${command.capability}`);
        }
      };

      return {
        async init(config: DeviceConfig) {
          try {
            spec = parseCuelistSpec(String(config.cuelists ?? ''));
          } catch (error) {
            ctx.updateStatus('bad_config', (error as Error).message);
            throw error;
          }
          const target = `${host}:${port}`;
          host = String(config.host ?? '');
          port = Number(config.port ?? DEFAULT_PORT);
          // ONYX's own server can't say what is on, so what was asked for before a dropped
          // connection is still the best answer, however many attempts reconnecting takes.
          // Forgetting it would show a running cuelist as off, and turning it "on" would step it
          // to its next cue.
          if (server !== 'onyx' || target !== `${host}:${port}`) {
            holds.clear();
            levels.clear();
          }
          pollMs = t.pollMs ?? Number(config.pollMs ?? 1000);
          fadeMs = t.fadeMs ?? Number(config.fadeSeconds ?? 10) * 1000;
          server = 'onyx';
          parser = new ReplyParser();
          listed = new Map();
          active = new Set();
          onyxRunning = undefined;
          published = '';
          shown = [];
          nextListAt = nextRunningAt = 0;

          const connection = new Socket();
          socket = connection;
          connection.setNoDelay(true);
          connection.setKeepAlive(true, 5_000);
          connection.on('data', onData);

          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () =>
                fail(new Error(`No connection to ${host}:${port} within ${t.connectTimeoutMs} ms`)),
              t.connectTimeoutMs,
            );
            const fail = (error: Error) => {
              clearTimeout(timer);
              reject(error);
            };
            connection.once('error', fail);
            connection.once('connect', () => {
              clearTimeout(timer);
              connection.off('error', fail);
              resolve();
            });
            connection.connect(port, host);
          });
          alive = true;

          let closed: (() => void) | undefined;
          connection.on('error', (error) => ctx.log('warn', `Socket error: ${error.message}`));
          connection.on('close', () => {
            closed?.();
            if (!alive) return;
            teardown();
            ctx.connectionLost('ONYX closed the connection');
          });
          const closedEarly = new Promise<never>((_, reject) => {
            closed = () => reject(new Error(`${host}:${port} closed the connection`));
          });
          closedEarly.catch(() => {});

          // Manager greets first; ONYX's own server is not known to say anything.
          await Promise.race([
            new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, t.bannerMs);
              onUnsolicited = () => {
                clearTimeout(timer);
                resolve();
              };
            }),
            closedEarly,
          ]);
          onUnsolicited = undefined;

          // Only Manager can list cuelists, which also tells the servers apart if the banner
          // didn't. ONYX's own server answers "400" or nothing.
          const reply = await Promise.race([request(commands.listCuelists), closedEarly]);
          const list = reply && parseListReply(reply);
          if (list) {
            server = 'manager';
            listed = new Map(list.map((c) => [c.number, c.name]));
          }
          closed = undefined;
          if (!alive) throw new Error(`${host}:${port} closed the connection`);

          if (server === 'manager') {
            // Manager says what is on; nothing remembered from ONYX's own server applies.
            holds.clear();
            levels.clear();
            nextListAt = Date.now() + t.listEveryMs;
            publishEntities();
            ctx.log(
              'info',
              `Connected to ONYX Manager at ${host}:${port}: ${listed.size} cuelists in the show`,
            );
            await poll();
          } else {
            publishEntities();
            ctx.log('info', `Connected to ONYX at ${host}:${port}: commands only`);
            ctx.updateStatus(
              'unknown_warning',
              spec.size === 0
                ? "Connected to ONYX's own telnet server, which can't list cuelists or report which are active. List cuelists in the config, or connect to ONYX Manager's telnet port instead."
                : "Connected to ONYX's own telnet server, which can't report which cuelists are active: panels show what Enlighten last asked for. Connect to ONYX Manager's telnet port for live state.",
            );
          }
        },

        async destroy() {
          teardown();
        },

        async handleCommand(command: LocalCommand) {
          if (onyxRunning === false) throw new DriverError('unavailable', 'ONYX is not running');

          const cuelist = CUELIST_KEY.exec(command.entity);
          if (cuelist) {
            const n = Number(cuelist[1]);
            if (!shown.includes(n)) {
              throw new DriverError('unknown_entity', `No cuelist ${n} on this device`);
            }
            return cuelistCommand(n, command);
          }

          const trigger = TRIGGER_BY_KEY.get(command.entity);
          if (trigger) {
            if (command.capability !== 'trigger') {
              throw new DriverError('unsupported', `${trigger.name} can only be fired`);
            }
            await send(trigger.line);
            if (trigger.releasesAll) {
              for (const n of shown) if (isOn(n)) hold(n, false);
              for (const n of shown) publishCuelist(n);
            }
            pollSoon();
            return;
          }

          if (command.entity === STATUS_KEY) {
            throw new DriverError('unsupported', 'The ONYX status is read-only');
          }
          throw new DriverError('unknown_entity', `No entity "${command.entity}"`);
        },
      };
    },
  });
}

export default createOnyxDriver();
