/**
 * Roku driver: one device per Roku TV (or Roku streaming player), using the shared TV layout
 * from `@enlighten/core` (see tv.ts), so dashboards and scripts carry over to other brands:
 *
 * - `tv`: `power`, `source-select` of the TV's inputs (`hdmi1`, `av1`, `tuner`, labelled with
 *   the names set on the TV), and `remote` with the keys the Roku accepts
 * - `apps`: `source-select` of the installed apps, plus `home` (optional, on by default)
 *
 * A streaming player has no power, inputs, speakers or tuner, so its `tv` entity (named
 * "Roku") has only `remote`. Roku reports no volume, so there is no `volume` entity: the
 * remote's `volume-up`, `volume-down` and `mute` keys step it instead.
 *
 * ECP pushes nothing, so the driver polls power and the on-screen app (default every 3 s, and
 * faster for a few seconds after each command, so a panel sees the change quickly) and
 * re-reads the app list every minute. Two failed polls in a row mean the TV is gone; the host
 * then reconnects with backoff. A TV without Fast TV start stops answering when it is off,
 * which looks the same: the device shows as disconnected until someone turns it on by hand.
 */
import {
  DriverError,
  TV_ENTITY,
  TV_HOME_OPTION,
  defineDriver,
  tvEntities,
  type DeviceConfig,
  type DriverContext,
  type DriverInstance,
  type LocalCommand,
  type PowerStateValue,
} from '@enlighten/core';
import { fetchDevice, messageOf } from '@enlighten/driver-kit';
import {
  inputIdOf,
  keysFor,
  parseActiveApp,
  parseApps,
  parseDeviceInfo,
  powerStateOf,
  rokuKeyFor,
  type RokuApp,
} from './ecp.ts';
import { manifest } from './manifest.ts';

export { manifest };

export interface RokuOptions {
  requestTimeoutMs?: number;
  /** Poll interval while a command's effect is expected. */
  burstPollMs?: number;
  /** How long after a command to poll at the burst interval. */
  burstMs?: number;
  /** How often to re-read the installed apps and input names. */
  appsRefreshMs?: number;
  /** Gap between repeated key presses. */
  keyGapMs?: number;
}

interface Settings {
  base: string;
  pollMs: number;
  apps: boolean;
}

interface Input {
  id: string;
  label: string;
  rokuId: string;
}

const FORBIDDEN =
  'The Roku refused the command. On the TV, set Settings › System › Advanced system settings › Control by mobile apps › Network access to Default or Permissive.';

/** Inputs with a Roku key of their own. A TV that is off ignores them: see `wake`. */
const INPUT_KEYS: Record<string, string> = {
  hdmi1: 'InputHDMI1',
  hdmi2: 'InputHDMI2',
  hdmi3: 'InputHDMI3',
  hdmi4: 'InputHDMI4',
  av1: 'InputAV1',
  tuner: 'InputTuner',
};

function settingsOf(config: DeviceConfig): Settings | string {
  let host = String(config.host ?? '').trim();
  if (host === '') return 'Enter the TV’s IP address';
  if (host.includes(':') && !host.startsWith('[')) host = `[${host}]`;
  const port = Number(config.port ?? 8060);
  return {
    base: `http://${host}:${port}`,
    pollMs: Math.max(1, Number(config.pollInterval ?? 3)) * 1000,
    apps: config.apps !== false,
  };
}

export function createRokuDriver(ctx: DriverContext, options: RokuOptions = {}): DriverInstance {
  const requestTimeoutMs = options.requestTimeoutMs ?? 3_000;
  const burstPollMs = options.burstPollMs ?? 500;
  const burstMs = options.burstMs ?? 8_000;
  const appsRefreshMs = options.appsRefreshMs ?? 60_000;
  const keyGapMs = options.keyGapMs ?? 120;
  // Short of the 4 s after which panels drop a pending command.
  const wakeMs = 2_500;
  const wakePollMs = 250;

  let settings: Settings | undefined;
  /** Bumped on every init and destroy, so a poll from an old connection reports nothing. */
  let generation = 0;
  let alive = false;
  let timer: NodeJS.Timeout | undefined;
  let polling = false;
  let burstUntil = 0;
  let misses = 0;
  /** The kind of request the Roku last refused, until one like it works again. */
  let refused: 'GET' | 'POST' | undefined;

  let info: Record<string, string> = {};
  let isTv = false;
  let keys: string[] = [];
  let apps: RokuApp[] = [];
  let appsReadAt = 0;
  let power: PowerStateValue = 'unknown';
  /** What is on screen: an app, `null` for the home screen, `undefined` before the first read. */
  let active: RokuApp | null | undefined;

  const request = async (method: 'GET' | 'POST', path: string): Promise<string> => {
    const { response, body } = await fetchDevice(settings!.base + path, {
      device: 'the Roku',
      timeoutMs: requestTimeoutMs,
      method,
      read: (r) => r.text(),
    });
    if (response.status === 403) {
      refused = method;
      ctx.updateStatus('unknown_warning', FORBIDDEN);
      throw new DriverError('device_error', FORBIDDEN);
    }
    if (!response.ok) {
      throw new DriverError('device_error', `The Roku answered ${response.status} to ${path}`);
    }
    // Queries can work while commands are refused, so only a command clears a refused command.
    if (refused === method) {
      refused = undefined;
      ctx.updateStatus('ok');
    }
    return body;
  };

  const inputs = (): Input[] => {
    const seen = new Set<string>();
    const result: Input[] = [];
    for (const app of apps) {
      const id = inputIdOf(app);
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      result.push({ id, label: app.name, rokuId: app.id });
    }
    return result;
  };

  const channels = () => apps.filter((app) => app.type === 'appl');

  const report = () => {
    if (isTv) {
      ctx.updateState(TV_ENTITY.tv, 'power', { state: power });
      const showing = power === 'on' && active ? inputIdOf(active) : undefined;
      ctx.updateState(TV_ENTITY.tv, 'source-select', {
        selected: showing ?? null,
        options: inputs().map(({ id, label }) => ({ id, label })),
      });
    }
    if (settings?.apps) {
      let selected: string | null = null;
      if ((!isTv || power === 'on') && active !== undefined) {
        selected = active === null ? TV_HOME_OPTION : active.type === 'appl' ? active.id : null;
      }
      ctx.updateState(TV_ENTITY.apps, 'source-select', {
        selected,
        options: [
          { id: TV_HOME_OPTION, label: 'Home' },
          ...channels().map((app) => ({ id: app.id, label: app.name })),
        ],
      });
    }
  };

  const readApps = async () => {
    apps = parseApps(await request('GET', '/query/apps'));
    appsReadAt = Date.now();
  };

  const poll = async () => {
    const [infoXml, activeXml] = await Promise.all([
      request('GET', '/query/device-info'),
      request('GET', '/query/active-app'),
    ]);
    info = parseDeviceInfo(infoXml);
    if (isTv) power = powerStateOf(info['power-mode']);
    active = parseActiveApp(activeXml);
    const age = Date.now() - appsReadAt;
    // An app that isn't in the list was installed since; read the list again, but not on
    // every poll if the Roku never lists it.
    const unknown = active !== null && !apps.some((app) => app.id === active!.id);
    if (age >= appsRefreshMs || (unknown && age >= 15_000)) await readApps();
  };

  const schedule = (delayMs?: number) => {
    clearTimeout(timer);
    if (!alive) return;
    const delay = delayMs ?? (Date.now() < burstUntil ? burstPollMs : settings!.pollMs);
    timer = setTimeout(() => void tick(), delay);
  };

  const tick = async () => {
    const mine = generation;
    polling = true;
    try {
      await poll();
      if (mine !== generation) return;
      misses = 0;
      report();
    } catch (error) {
      if (mine !== generation) return;
      if (++misses >= 2) {
        ctx.connectionLost(`The Roku stopped answering (${messageOf(error)})`);
        return;
      }
      ctx.log('debug', `A poll failed, trying again: ${messageOf(error)}`);
    } finally {
      if (mine === generation) polling = false;
    }
    if (mine === generation) schedule();
  };

  /** Poll quickly for a while, to report a command's effect soon after the Roku acts on it. */
  const burst = () => {
    burstUntil = Date.now() + burstMs;
    if (!polling) schedule(burstPollMs);
  };

  const press = (rokuKey: string) => request('POST', `/keypress/${encodeURIComponent(rokuKey)}`);
  const launch = (appId: string) => request('POST', `/launch/${encodeURIComponent(appId)}`);

  /**
   * Turn a TV that is off on, and wait until it says so; true if it had to. A real one (Roku OS
   * 16) neither answers nor obeys an input key while it is off or for its first second on.
   */
  const wake = async (): Promise<boolean> => {
    if (!isTv || power !== 'off') return false;
    await press('PowerOn');
    const deadline = Date.now() + wakeMs;
    do {
      await new Promise((resolve) => setTimeout(resolve, wakePollMs));
      const now = parseDeviceInfo(await request('GET', '/query/device-info'));
      if (powerStateOf(now['power-mode']) === 'on') return true;
    } while (Date.now() < deadline);
    throw new DriverError('timeout', 'The TV did not turn on');
  };

  const requireEntity = (command: LocalCommand, key: string) => {
    if (command.entity !== key) {
      throw new DriverError('unsupported', `${command.entity} can’t ${command.capability}`);
    }
  };

  return {
    async init(config) {
      const parsed = settingsOf(config);
      if (typeof parsed === 'string') {
        ctx.updateStatus('bad_config', parsed);
        throw new Error(parsed);
      }
      settings = parsed;
      const mine = ++generation;
      misses = 0;
      refused = undefined;
      burstUntil = 0;
      polling = false;

      info = parseDeviceInfo(await request('GET', '/query/device-info'));
      isTv = info['is-tv'] === 'true';
      keys = keysFor(info);
      await readApps();
      active = parseActiveApp(await request('GET', '/query/active-app'));
      power = isTv ? powerStateOf(info['power-mode']) : 'unknown';
      if (mine !== generation) return;

      const name = info['user-device-name'] || info['friendly-device-name'] || 'Roku';
      ctx.log(
        'info',
        `Connected to ${name} (${info['model-name'] ?? 'unknown model'}, Roku OS ${info['software-version'] ?? '?'})`,
      );
      ctx.setEntities(
        tvEntities({
          name: isTv ? 'TV' : 'Roku',
          power: isTv,
          inputs: isTv,
          remoteKeys: keys,
          apps: settings.apps,
        }),
      );
      report();
      alive = true;
      schedule();
    },

    async destroy() {
      alive = false;
      generation++;
      clearTimeout(timer);
      timer = undefined;
    },

    async handleCommand(command: LocalCommand) {
      switch (command.capability) {
        case 'power': {
          requireEntity(command, TV_ENTITY.tv);
          if (!isTv) throw new DriverError('unsupported', 'A Roku player has no power control');
          const wanted =
            command.action === 'set' ? command.params.state : power === 'on' ? 'off' : 'on';
          await press(wanted === 'on' ? 'PowerOn' : 'PowerOff');
          break;
        }

        case 'source-select': {
          const option = command.params.option;
          if (command.entity === TV_ENTITY.tv && isTv) {
            const input = inputs().find((i) => i.id === option);
            if (!input) throw new DriverError('invalid_params', `The TV has no input "${option}"`);
            const key = INPUT_KEYS[input.id];
            // Just after waking, the TV takes a launch but not yet the key.
            const woken = await wake();
            await (key && !woken ? press(key) : launch(input.rokuId));
          } else if (command.entity === TV_ENTITY.apps && settings?.apps) {
            if (option === TV_HOME_OPTION) {
              await wake();
              await press('Home');
            } else {
              if (!channels().some((app) => app.id === option)) {
                throw new DriverError('invalid_params', `No app "${option}" is installed`);
              }
              await wake();
              await launch(option);
            }
          } else {
            throw new DriverError('unsupported', `${command.entity} has no options`);
          }
          break;
        }

        case 'remote': {
          requireEntity(command, TV_ENTITY.tv);
          const { key, repeat = 1 } = command.params;
          const rokuKey = rokuKeyFor(key);
          if (!rokuKey || !keys.includes(key)) {
            throw new DriverError('invalid_params', `This Roku has no "${key}" key`);
          }
          for (let i = 0; i < repeat; i++) {
            if (i > 0) await new Promise((resolve) => setTimeout(resolve, keyGapMs));
            await press(rokuKey);
          }
          break;
        }

        default:
          throw new DriverError(
            'unsupported',
            `A Roku can’t ${command.capability}.${command.action}`,
          );
      }
      burst();
    },
  };
}

export default defineDriver({ manifest, create: (ctx) => createRokuDriver(ctx) });
