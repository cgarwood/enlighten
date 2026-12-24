/**
 * Spotify driver, over the Spotify Web API (see README.md).
 *
 * Entities, with the same keys and capabilities as the simulator's `music` profile, so its
 * dashboards work unchanged:
 * - `spotify`: transport (play, pause, next, previous, seek, shuffle, repeat), now-playing, a
 *   playhead clock, source-select over the account's playlists, level (the device's volume)
 *   and browse (playlists, their tracks and search; library.ts).
 * - `spotify-output`: source-select over the Spotify Connect devices; selecting one moves
 *   playback there.
 *
 * Spotify has no push for playback, so the driver asks every few seconds while something plays
 * and less often while nothing does, and soon after each command so panels see it confirmed.
 * Signed out, offline or slowed down by a 429, it says so in the device status, which takes the
 * entities offline with that reason, and keeps checking until it can carry on.
 */
import {
  clockValueAt,
  DriverError,
  defineDriver,
  type ClockState,
  type DeviceConfig,
  type DeviceSecrets,
  type DriverContext,
  type DriverInstance,
  type LocalCommand,
  type LocalEntityDefinition,
  type SignInFinish,
  type SignInStart,
} from '@enlighten/core';
import { reasonOf } from '@enlighten/driver-kit';
import { RateLimitedError, SpotifyApi, SpotifyError } from './api.ts';
import {
  authorizeUrl,
  codeChallenge,
  codeFromRedirect,
  codeVerifier,
  OfflineError,
  requestTokens,
  SignedOutError,
} from './auth.ts';
import { Library, type PlayBody } from './library.ts';
import { manifest } from './manifest.ts';
import {
  imageUrl,
  parseDevices,
  parsePlayback,
  SPOTIFY_ID,
  SPOTIFY_REPEAT,
  type Playback,
  type SpotifyDevice,
} from './playback.ts';

export interface SpotifyTimings {
  requestTimeoutMs: number;
  /** How often to read playback while something plays. */
  activePollMs: number;
  /** ...and while nothing does, or Spotify can't be reached. */
  idlePollMs: number;
  /** How soon after a command to read playback, and how often for a few seconds after. */
  confirmPollMs: number;
  /** How often to read the list of devices. */
  devicesPollMs: number;
  /** How often to read the account's playlists. */
  playlistsPollMs: number;
}

export interface SpotifyEndpoints {
  accountsUrl: string;
  apiUrl: string;
  /** Tests: fetch pictures from here instead of Spotify's picture hosts. */
  imageOrigin?: string;
}

const DEFAULT_TIMINGS: SpotifyTimings = {
  requestTimeoutMs: 5_000,
  activePollMs: 3_000,
  idlePollMs: 10_000,
  confirmPollMs: 400,
  devicesPollMs: 15_000,
  playlistsPollMs: 5 * 60_000,
};

const DEFAULT_ENDPOINTS: SpotifyEndpoints = {
  accountsUrl: 'https://accounts.spotify.com',
  apiUrl: 'https://api.spotify.com/v1/',
};

/** Read playback quickly for this long after a command. */
const CONFIRM_WINDOW_MS = 3_000;
/** Polls come every few seconds and the network adds a little, so allow some drift. */
const PLAYHEAD_TOLERANCE_MS = 1_500;
/** Sign-ins started at once; the oldest is forgotten. */
const MAX_SIGN_INS = 5;

const PLAYER = 'spotify';
const OUTPUT = 'spotify-output';

const ENTITIES: LocalEntityDefinition[] = [
  {
    key: PLAYER,
    name: 'Spotify',
    capabilities: {
      transport: {
        actions: ['play', 'pause', 'next', 'previous', 'seek', 'shuffle', 'repeat'],
      },
      'now-playing': {},
      clock: { toleranceMs: PLAYHEAD_TOLERANCE_MS },
      'source-select': {},
      level: {},
      browse: {},
    },
  },
  { key: OUTPUT, name: 'Spotify output', capabilities: { 'source-select': {} } },
];

type Problem = { status: 'authentication_failure' | 'connection_failure'; message: string };

const NOT_SIGNED_IN = 'Not signed in to Spotify. Sign in under Admin › Devices.';
const SIGNED_OUT = 'Spotify no longer accepts the sign-in. Sign in again under Admin › Devices.';
const OFFLINE = 'No internet connection: can’t reach Spotify';
const NOTHING_PLAYING =
  'Nothing is playing on Spotify. Start it on a computer or speaker, or pick one under “Playing on”.';

export function createSpotifyDriver(
  ctx: DriverContext,
  options: { timings?: Partial<SpotifyTimings>; endpoints?: Partial<SpotifyEndpoints> } = {},
): DriverInstance {
  const t = { ...DEFAULT_TIMINGS, ...options.timings };
  const endpoints = { ...DEFAULT_ENDPOINTS, ...options.endpoints };
  const api = new SpotifyApi({
    accountsUrl: endpoints.accountsUrl,
    apiUrl: endpoints.apiUrl,
    timeoutMs: t.requestTimeoutMs,
  });
  const library = new Library(api);
  api.onRefreshToken = (token) => ctx.saveConfig({}, { refreshToken: token });

  let clientId = '';
  let defaultDevice = '';
  let running = false;
  let generation = 0;
  let timer: NodeJS.Timeout | undefined;
  let confirmUntil = 0;
  let devicesAt = -Infinity;
  let playlistsAt = -Infinity;
  let playback: Playback | undefined;
  let devices: SpotifyDevice[] = [];
  let clock: ClockState | undefined;
  let problem: Problem | undefined;
  /** Sign-ins started and not finished: the PKCE verifier by `state`. */
  const signIns = new Map<string, string>();

  // --- status -------------------------------------------------------------------------------

  function report(next: Problem | undefined) {
    if (next?.message === problem?.message && next?.status === problem?.status) return;
    problem = next;
    if (next) {
      ctx.log('warn', next.message);
      ctx.updateStatus(next.status, next.message);
    } else {
      ctx.log('info', 'Spotify answers again');
      ctx.updateStatus('ok');
    }
  }

  // --- publishing ---------------------------------------------------------------------------

  function publishPlayer() {
    const track = playback?.track;
    ctx.updateState(PLAYER, 'transport', {
      state: playback?.playing ? 'playing' : track ? 'paused' : 'stopped',
      shuffle: playback?.shuffle ?? false,
      repeat: playback?.repeat ?? 'off',
    });
    ctx.updateState(
      PLAYER,
      'now-playing',
      track
        ? {
            title: track.title,
            artist: track.artist,
            ...(track.album ? { album: track.album } : {}),
            ...(track.image ? { image: track.image } : {}),
          }
        : {},
    );
    publishClock();
    publishPlaylists();
    const volume = playback?.device?.volume;
    if (volume !== undefined) ctx.updateState(PLAYER, 'level', { value: volume / 100 });
  }

  /** Re-send the playhead only when it moved off the prediction, as clocks should. */
  function publishClock() {
    const now = Date.now();
    const next: ClockState = {
      kind: 'playhead',
      ms: playback?.progressMs ?? 0,
      at: now,
      rate: playback?.playing ? 1 : 0,
      durationMs: playback?.track?.durationMs ?? 0,
    };
    const drifted =
      !clock ||
      clock.rate !== next.rate ||
      clock.durationMs !== next.durationMs ||
      Math.abs(clockValueAt(clock, now) - next.ms) > PLAYHEAD_TOLERANCE_MS;
    if (!drifted) return;
    clock = next;
    ctx.updateState(PLAYER, 'clock', next);
  }

  function publishPlaylists() {
    const context = playback?.context;
    ctx.updateState(PLAYER, 'source-select', {
      selected: context?.type === 'playlist' ? context.id : null,
      options: library.playlists.map((p) => ({ id: p.id, label: p.name })),
    });
  }

  function publishOutput() {
    const active = playback?.device;
    const list = [...devices];
    if (active && !list.some((d) => d.id === active.id)) list.unshift(active);
    ctx.updateState(OUTPUT, 'source-select', {
      selected: active?.id ?? null,
      options: list.map((d) => ({ id: d.id, label: d.name })),
    });
  }

  // --- polling ------------------------------------------------------------------------------

  function schedule(ms: number) {
    clearTimeout(timer);
    const mine = generation;
    timer = setTimeout(() => {
      if (mine === generation) void poll();
    }, ms);
  }

  /** Read playback soon, then quickly for a few seconds, so panels see a command confirmed. */
  function confirmSoon() {
    confirmUntil = Date.now() + CONFIRM_WINDOW_MS;
    devicesAt = -Infinity;
    schedule(t.confirmPollMs);
  }

  async function readDevices() {
    devices = parseDevices(await api.request('GET', '/me/player/devices'));
    devicesAt = Date.now();
  }

  async function poll() {
    timer = undefined;
    if (!running) return;
    const mine = generation;
    if (!api.signedIn) {
      report({ status: 'authentication_failure', message: NOT_SIGNED_IN });
      return; // until someone signs in
    }
    let next = t.idlePollMs;
    try {
      const now = Date.now();
      if (now - playlistsAt >= t.playlistsPollMs) {
        await library.loadPlaylists();
        playlistsAt = Date.now();
      }
      if (now - devicesAt >= t.devicesPollMs) await readDevices();
      const data = await api.request('GET', '/me/player', {
        query: { additional_types: 'episode' },
      });
      if (mine !== generation) return;
      playback = parsePlayback(data);
      publishPlayer();
      publishOutput();
      report(undefined);
      if (playback?.playing) next = t.activePollMs;
      if (Date.now() < confirmUntil) next = Math.max(t.confirmPollMs, 1_000);
    } catch (error) {
      if (mine !== generation) return;
      const wait = failed(error);
      if (wait === undefined) return;
      next = wait;
    }
    schedule(next);
  }

  /** Report a failed poll; how long to wait before the next, or undefined to stop polling. */
  function failed(error: unknown): number | undefined {
    if (error instanceof SignedOutError) {
      api.signOut();
      library.clear();
      report({ status: 'authentication_failure', message: SIGNED_OUT });
      return undefined;
    }
    if (error instanceof OfflineError) {
      report({ status: 'connection_failure', message: `${OFFLINE} (${reasonOf(error)})` });
      return t.idlePollMs;
    }
    if (error instanceof RateLimitedError) {
      ctx.log('warn', `${error.message} before asking again`);
      return Math.max(error.retryAfterMs, t.activePollMs);
    }
    ctx.log('warn', `Reading playback failed: ${reasonOf(error)}`);
    return t.idlePollMs;
  }

  // --- commands -----------------------------------------------------------------------------

  /** A command's failure in words a panel can show. */
  function commandError(error: unknown): DriverError {
    if (error instanceof DriverError) return error;
    if (error instanceof SpotifyError) {
      if (error.reason === 'PREMIUM_REQUIRED') {
        return new DriverError('unavailable', 'Spotify Premium is needed to control playback');
      }
      if (error.reason === 'NO_ACTIVE_DEVICE' || error.status === 404) {
        return new DriverError('unavailable', NOTHING_PLAYING);
      }
      return new DriverError('device_error', `Spotify refused: ${error.message}`);
    }
    if (error instanceof RateLimitedError) {
      return new DriverError(
        'unavailable',
        `Spotify asked to slow down. Try again in ${Math.ceil(error.retryAfterMs / 1000)} s.`,
      );
    }
    if (error instanceof OfflineError) return new DriverError('unavailable', OFFLINE);
    if (error instanceof SignedOutError) return new DriverError('unavailable', NOT_SIGNED_IN);
    return new DriverError('device_error', reasonOf(error));
  }

  /** The device to play on when Spotify has none active: the default device, if set. */
  async function fallbackDevice(): Promise<string> {
    if (!defaultDevice) throw new DriverError('unavailable', NOTHING_PLAYING);
    await readDevices();
    const wanted = defaultDevice.trim().toLowerCase();
    const found = devices.find((d) => d.name.trim().toLowerCase() === wanted);
    if (!found) {
      throw new DriverError(
        'unavailable',
        `“${defaultDevice}” isn’t on Spotify right now. Open Spotify on it, or pick another device under “Playing on”.`,
      );
    }
    return found.id;
  }

  async function play(body?: PlayBody) {
    const deviceId = playback?.device ? undefined : await fallbackDevice();
    await api.request('PUT', '/me/player/play', {
      ...(deviceId ? { query: { device_id: deviceId } } : {}),
      ...(body ? { body } : {}),
    });
  }

  async function carryOut(command: LocalCommand): Promise<void> {
    if (command.entity === OUTPUT && command.capability === 'source-select') {
      const id = command.params.option;
      if (!SPOTIFY_ID.test(id)) throw new DriverError('invalid_params', 'No such device');
      await api.request('PUT', '/me/player', {
        body: { device_ids: [id], play: playback?.playing ?? false },
      });
      return;
    }
    if (command.entity !== PLAYER) {
      throw new DriverError('unsupported', `No entity "${command.entity}"`);
    }
    switch (command.capability) {
      case 'transport':
        switch (command.action) {
          case 'play':
            return play();
          case 'pause':
            await api.request('PUT', '/me/player/pause');
            return;
          case 'next':
            await api.request('POST', '/me/player/next');
            return;
          case 'previous':
            await api.request('POST', '/me/player/previous');
            return;
          case 'seek':
            await api.request('PUT', '/me/player/seek', {
              query: { position_ms: command.params.ms },
            });
            return;
          case 'shuffle':
            await api.request('PUT', '/me/player/shuffle', {
              query: { state: command.params.on },
            });
            return;
          case 'repeat':
            await api.request('PUT', '/me/player/repeat', {
              query: { state: SPOTIFY_REPEAT[command.params.mode] },
            });
            return;
          default:
            throw new DriverError('unsupported', `Spotify can't ${command.action}`);
        }
      case 'source-select': {
        const id = command.params.option;
        if (!SPOTIFY_ID.test(id)) throw new DriverError('invalid_params', 'No such playlist');
        return play({ context_uri: `spotify:playlist:${id}` });
      }
      case 'level': {
        if (playback?.device && !playback.device.supportsVolume) {
          throw new DriverError('unsupported', `${playback.device.name} doesn’t take volume`);
        }
        await api.request('PUT', '/me/player/volume', {
          query: { volume_percent: Math.round(command.params.value * 100) },
        });
        return;
      }
      case 'browse':
        return play(library.playBody(command.params.path));
      default:
        throw new DriverError('unsupported', `Spotify has no ${command.capability}`);
    }
  }

  // --- the instance -------------------------------------------------------------------------

  function applyConfig(config: DeviceConfig, secrets: DeviceSecrets) {
    clientId = typeof config.clientId === 'string' ? config.clientId.trim() : '';
    defaultDevice = typeof config.defaultDevice === 'string' ? config.defaultDevice.trim() : '';
    const token = typeof secrets.refreshToken === 'string' ? secrets.refreshToken : '';
    api.setCredentials(clientId, token);
  }

  return {
    async init(config, secrets) {
      applyConfig(config, secrets);
      generation++;
      running = true;
      problem = undefined;
      clock = undefined;
      devicesAt = -Infinity;
      playlistsAt = -Infinity;
      ctx.setEntities(ENTITIES);
      publishPlayer();
      publishOutput();
      // After `init` resolves, so a status the first poll reports isn't replaced by "ok".
      schedule(0);
    },

    async configUpdated(config, secrets) {
      applyConfig(config, secrets);
      playlistsAt = -Infinity;
      schedule(0);
    },

    async destroy() {
      running = false;
      generation++;
      clearTimeout(timer);
      timer = undefined;
    },

    async handleCommand(command) {
      if (!api.signedIn) throw new DriverError('unavailable', NOT_SIGNED_IN);
      try {
        await carryOut(command);
      } catch (error) {
        throw commandError(error);
      } finally {
        confirmSoon();
      }
    },

    async handleBrowse({ entity, path, query }) {
      if (entity !== PLAYER) throw new DriverError('unsupported', `${entity} can't be browsed`);
      try {
        return await library.browse(path, query, playback);
      } catch (error) {
        throw commandError(error);
      }
    },

    async fetchAsset(path) {
      const url = imageUrl(path);
      if (!url) throw new DriverError('not_found', 'No such picture');
      const target = endpoints.imageOrigin
        ? `${endpoints.imageOrigin}${new URL(url).pathname}`
        : url;
      let response: Response;
      try {
        response = await fetch(target, { signal: AbortSignal.timeout(t.requestTimeoutMs) });
      } catch (error) {
        throw new DriverError('unavailable', `Can’t fetch the picture: ${reasonOf(error)}`);
      }
      if (!response.ok) throw new DriverError('not_found', 'Spotify has no such picture');
      return {
        contentType: response.headers.get('content-type') ?? 'image/jpeg',
        data: new Uint8Array(await response.arrayBuffer()),
      };
    },

    async beginSignIn({ redirectUri, state }: SignInStart) {
      if (!clientId) {
        throw new DriverError('invalid_params', 'Enter the Client ID and save it first');
      }
      const verifier = codeVerifier();
      signIns.set(state, verifier);
      while (signIns.size > MAX_SIGN_INS) signIns.delete(signIns.keys().next().value!);
      return {
        url: authorizeUrl(endpoints.accountsUrl, {
          clientId,
          redirectUri,
          state,
          challenge: codeChallenge(verifier),
        }),
      };
    },

    async finishSignIn({ url, state, redirectUri }: SignInFinish) {
      const verifier = signIns.get(state);
      if (!verifier) throw new DriverError('invalid_params', 'That sign-in expired. Start again.');
      const code = codeFromRedirect(url, state);
      signIns.delete(state);
      let tokens;
      try {
        tokens = await requestTokens(
          endpoints.accountsUrl,
          {
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectUri,
            client_id: clientId,
            code_verifier: verifier,
          },
          { timeoutMs: t.requestTimeoutMs },
        );
      } catch (error) {
        if (error instanceof SignedOutError) {
          throw new DriverError('invalid_params', `Spotify refused the code: ${error.message}`);
        }
        throw commandError(error);
      }
      if (!tokens.refreshToken) throw new DriverError('device_error', 'Spotify sent no token');
      api.useTokens(tokens);
      ctx.saveConfig({}, { refreshToken: tokens.refreshToken });
      ctx.log('info', 'Signed in to Spotify');
      playlistsAt = -Infinity;
      devicesAt = -Infinity;
      if (running) schedule(0);
    },
  };
}

export default defineDriver({ manifest, create: (ctx) => createSpotifyDriver(ctx) });
