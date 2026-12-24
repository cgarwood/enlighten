/**
 * ProPresenter 7 driver, over its documented network API (HTTP + a streaming status feed).
 *
 * Entities:
 * - `next`, `previous`: trigger the next/previous cue in the active playlist or library.
 * - `presentation` (status: name and slide number), `slide` (status: current slide text).
 * - `look`: source-select over the saved audience looks.
 * - `audience-screens`, `stage-screens`: power on/off.
 * - `timer-<uuid>`: one controllable clock per timer; `video-countdown`: a read-only clock.
 * - `media`, `audio`: transport, now-playing and a playhead clock. ProPresenter calls the media
 *   transport layer "presentation".
 * - `clear-<layer>` per layer, `clear-group-<uuid>` per clear group, `macro-<uuid>` per macro.
 * - `slides`, `playlist`, `announcement`: sequences (decks.ts).
 * - `message-<uuid>`, `prop-<uuid>`, `stage-message`, `stage-screen-<uuid>`, `capture`
 *   (extras.ts).
 * - `library`, `playlists`, `media-library`, `audio-library`: browse, plus thumbnails
 *   (library.ts).
 *
 * State arrives on one `POST /v1/status/updates` stream; the lists that have no stream (looks,
 * macros, clear groups) are re-read every minute. Protocol details and their uncertainties are
 * in protocol.ts.
 */
import {
  DriverError,
  defineDriver,
  type ClockState,
  type DeviceConfig,
  type DriverContext,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import { createApi, HttpError, type Part, type PartContext } from './api.ts';
import { parseStyledList, type StyledItem } from './content.ts';
import { shouldResendClock } from './clock.ts';
import { Decks } from './decks.ts';
import { Extras } from './extras.ts';
import { Library } from './library.ts';
import { manifest } from './manifest.ts';
import {
  CLEAR_LAYERS,
  STREAMS,
  UpdateStreamParser,
  currentLookIndex,
  currentSlideText,
  keySegment,
  parseIdList,
  parseRejectedUrls,
  parseSeconds,
  parseTimeText,
  parseTimerConfigs,
  parseTimerStatuses,
  parseTransportItem,
  parseVersion,
  slideLayerShowing,
  timerMotion,
  type ItemId,
  type TimerConfig,
  type TimerStatus,
  type TransportItem,
} from './protocol.ts';

export interface ProPresenterTimings {
  requestTimeoutMs: number;
  /** With no update for this long, check that ProPresenter still answers. */
  idleCheckMs: number;
  /** How often to re-read looks, macros and clear groups, which have no stream. */
  listRefreshMs: number;
  /** A video countdown whose value hasn't changed for this long is shown as stopped. */
  countdownStallMs: number;
  /** How often to read the announcement's slide while one is showing (it has no stream). */
  announcementPollMs: number;
}

const DEFAULT_TIMINGS: ProPresenterTimings = {
  requestTimeoutMs: 4_000,
  idleCheckMs: 10_000,
  listRefreshMs: 60_000,
  countdownStallMs: 1_500,
  announcementPollMs: 1_000,
};

/** ProPresenter reports timers in whole seconds, so a prediction can be a second out. */
const TIMER_TOLERANCE_MS = 1_000;
const PLAYHEAD_TOLERANCE_MS = 500;

const LAYERS = [
  { key: 'media', name: 'Media', api: 'presentation', trigger: 'media' },
  { key: 'audio', name: 'Audio', api: 'audio', trigger: 'audio' },
] as const;
type LayerKey = (typeof LAYERS)[number]['key'];

const SCREENS = [
  { key: 'audience-screens', name: 'Audience screens', api: 'status/audience_screens' },
  { key: 'stage-screens', name: 'Stage screens', api: 'status/stage_screens' },
] as const;

const timerKey = (uuid: string) => `timer-${keySegment(uuid)}`;
const macroKey = (uuid: string) => `macro-${keySegment(uuid)}`;
const clearGroupKey = (uuid: string) => `clear-group-${keySegment(uuid)}`;
const clearLayerKey = (layer: string) => `clear-${layer.replace(/_/g, '-')}`;
const named = (item: ItemId, fallback: string) =>
  item.name.trim() || `${fallback} ${item.index + 1}`;

/** A macro's or clear group's colour and icon, for its entity. */
const styled = (item: StyledItem) => ({
  ...(item.color ? { color: item.color } : {}),
  ...(item.image ? { image: item.image } : {}),
});

/** Create the driver; tests pass shorter timings. */
export function createProPresenterDriver(timings: Partial<ProPresenterTimings> = {}) {
  const t = { ...DEFAULT_TIMINGS, ...timings };

  return defineDriver({
    manifest,
    create(ctx: DriverContext) {
      let base = '';
      let generation = 0;
      let stream: AbortController | undefined;
      let lastData = 0;
      const intervals: NodeJS.Timeout[] = [];
      let countdownStall: NodeJS.Timeout | undefined;

      let timers = new Map<string, TimerConfig>();
      let looks: ItemId[] = [];
      let lookIndex: number | undefined;
      let macros: StyledItem[] = [];
      let clearGroups: StyledItem[] = [];
      let entitySignature = '';
      let timersRefresh: Promise<void> | undefined;
      let ready = false;
      const timerStatus = new Map<string, TimerStatus>();

      const screenOn = new Map<string, boolean>();
      let slideText = '';
      let slideShowing: boolean | undefined;
      const transport = new Map<LayerKey, TransportItem | undefined>();
      const playheadMs = new Map<LayerKey, number>();
      const clocks = new Map<string, ClockState>();
      let countdownMs: number | undefined;

      // --- HTTP and parts ---------------------------------------------------------------------

      const api = createApi({ base: () => base, timeoutMs: t.requestTimeoutMs, log: ctx.log });
      const { request, tryGet } = api;

      const partContext: PartContext = {
        api,
        // Nothing is reported before the entities are declared.
        updateState: (key, capability, state) => {
          if (ready) ctx.updateState(key, capability, state);
        },
        log: ctx.log,
        entitiesChanged: () => {
          if (ready) publishEntities();
        },
      };
      const decks = new Decks(partContext, { announcementPollMs: t.announcementPollMs });
      const extras = new Extras(partContext);
      const library = new Library(partContext);
      library.liveUuid = () => decks.slides.presentation?.id.uuid;
      library.playingAudio = () => transport.get('audio')?.name;
      const parts: Part[] = [decks, extras, library];
      const streams = [...new Set([...STREAMS, ...parts.flatMap((p) => p.streams)])];

      // --- entities ---------------------------------------------------------------------------

      function buildEntities(): LocalEntityDefinition[] {
        const entities: LocalEntityDefinition[] = [
          { key: 'next', name: 'Next slide', capabilities: { trigger: {} } },
          { key: 'previous', name: 'Previous slide', capabilities: { trigger: {} } },
          { key: 'presentation', name: 'Presentation', capabilities: { status: {} } },
          { key: 'slide', name: 'Current slide', capabilities: { status: {} } },
          { key: 'look', name: 'Look', capabilities: { 'source-select': {} } },
          ...SCREENS.map(({ key, name }) => ({ key, name, capabilities: { power: {} } })),
          ...(LAYERS.map(({ key, name }) => ({
            key,
            name,
            capabilities: {
              transport: { actions: ['play', 'pause', 'next', 'previous'] },
              'now-playing': {},
              clock: { toleranceMs: PLAYHEAD_TOLERANCE_MS },
            },
          })) satisfies LocalEntityDefinition[]),
          {
            key: 'video-countdown',
            name: 'Video countdown',
            capabilities: { clock: { toleranceMs: TIMER_TOLERANCE_MS } },
          },
          ...[...timers.values()].map((timer) => ({
            key: timerKey(timer.id.uuid),
            name: named(timer.id, 'Timer'),
            capabilities: { clock: { controllable: true, toleranceMs: TIMER_TOLERANCE_MS } },
          })),
          ...CLEAR_LAYERS.map(([layer, name]) => ({
            key: clearLayerKey(layer),
            name,
            capabilities: { trigger: {} },
          })),
          ...clearGroups.map((group) => ({
            key: clearGroupKey(group.id.uuid),
            name: named(group.id, 'Clear group'),
            capabilities: { trigger: {} },
            ...styled(group),
          })),
          ...macros.map((macro) => ({
            key: macroKey(macro.id.uuid),
            name: named(macro.id, 'Macro'),
            capabilities: { trigger: {} },
            ...styled(macro),
          })),
          ...parts.flatMap((part) => part.entities()),
        ];
        // Two items with the same UUID would make duplicate keys; keep the first.
        const seen = new Set<string>();
        return entities.filter((e) => !seen.has(e.key) && seen.add(e.key));
      }

      function publishEntities() {
        const entities = buildEntities();
        const signature = JSON.stringify(entities);
        if (signature === entitySignature) return;
        entitySignature = signature;
        // The server keeps the state of entities that are still there.
        ctx.setEntities(entities);
      }

      // --- state ------------------------------------------------------------------------------

      function sendClock(key: string, next: ClockState, toleranceMs: number) {
        if (!shouldResendClock(clocks.get(key), next, toleranceMs)) return;
        clocks.set(key, next);
        ctx.updateState(key, 'clock', next);
      }

      function applyTimer(status: TimerStatus) {
        timerStatus.set(status.id.uuid, status);
        const config = timers.get(status.id.uuid);
        if (!config) {
          // A timer we don't know yet: read the list to learn what it is.
          void refreshTimers();
          return;
        }
        const { running, overrun } = timerMotion(status.state);
        const countsUp = config.kind === 'elapsed';
        sendClock(
          timerKey(config.id.uuid),
          {
            kind: countsUp ? 'countup' : 'countdown',
            ms: status.ms,
            at: Date.now(),
            rate: running ? (countsUp ? 1 : -1) : 0,
            ...(config.durationMs !== undefined ? { durationMs: config.durationMs } : {}),
            ...(overrun ? { overrun: true } : {}),
          },
          TIMER_TOLERANCE_MS,
        );
      }

      function applyTimerList(data: unknown) {
        const before = timers;
        timers = new Map(parseTimerConfigs(data).map((timer) => [timer.id.uuid, timer]));
        for (const uuid of before.keys()) {
          if (!timers.has(uuid)) {
            clocks.delete(timerKey(uuid));
            timerStatus.delete(uuid);
          }
        }
        if (!ready) return; // init declares entities and reads every timer once
        publishEntities();
        // A changed duration changes the clock; a new timer needs its first state.
        for (const status of timerStatus.values()) {
          if (timers.has(status.id.uuid)) applyTimer(status);
        }
        if ([...timers.keys()].some((uuid) => !before.has(uuid))) {
          void tryGet('/v1/timers/current').then((current) => {
            for (const status of parseTimerStatuses(current)) applyTimer(status);
          });
        }
      }

      function refreshTimers(): Promise<void> {
        timersRefresh ??= tryGet('/v1/timers')
          .then((data) => {
            if (data !== undefined) applyTimerList(data);
          })
          .finally(() => (timersRefresh = undefined));
        return timersRefresh;
      }

      /**
       * The video countdown is a bare time with no running state, so the driver infers it:
       * a value that changes is counting down; one that stops changing has stopped.
       */
      function applyVideoCountdown(data: unknown) {
        const ms = parseTimeText(data);
        if (ms === undefined) return;
        const moving = countdownMs !== undefined && ms !== countdownMs && ms > 0;
        countdownMs = ms;
        sendClock(
          'video-countdown',
          { kind: 'countdown', ms, at: Date.now(), rate: moving ? -1 : 0 },
          TIMER_TOLERANCE_MS,
        );
        clearTimeout(countdownStall);
        if (moving) {
          countdownStall = setTimeout(() => {
            const last = clocks.get('video-countdown');
            if (last && last.rate !== 0 && countdownMs !== undefined) {
              sendClock(
                'video-countdown',
                { kind: 'countdown', ms: countdownMs, at: Date.now(), rate: 0 },
                TIMER_TOLERANCE_MS,
              );
            }
          }, t.countdownStallMs);
          countdownStall.unref();
        }
      }

      function publishLook() {
        ctx.updateState('look', 'source-select', {
          selected: lookIndex === undefined ? null : (looks[lookIndex]?.uuid ?? null),
          options: looks.map((look) => ({ id: look.uuid, label: named(look, 'Look') })),
        });
      }

      function publishSlide() {
        ctx.updateState('slide', 'status', {
          value: slideShowing === false ? '' : slideText,
          severity: 'ok',
        });
      }

      function publishScreen(key: string) {
        const on = screenOn.get(key);
        ctx.updateState(key, 'power', {
          state: on === undefined ? 'unknown' : on ? 'on' : 'off',
        });
      }

      function publishTransport(key: LayerKey) {
        const item = transport.get(key);
        ctx.updateState(key, 'transport', {
          state: item?.playing ? 'playing' : item ? 'paused' : 'stopped',
        });
        ctx.updateState(
          key,
          'now-playing',
          item
            ? {
                ...(item.name ? { title: item.name } : {}),
                ...(item.artist ? { artist: item.artist } : {}),
              }
            : {},
        );
        publishPlayhead(key);
      }

      function publishPlayhead(key: LayerKey) {
        const item = transport.get(key);
        sendClock(
          key,
          {
            kind: 'playhead',
            ms: Math.max(0, playheadMs.get(key) ?? 0),
            at: Date.now(),
            rate: item?.playing ? 1 : 0,
            ...(item?.durationMs !== undefined ? { durationMs: item.durationMs } : {}),
          },
          PLAYHEAD_TOLERANCE_MS,
        );
      }

      function applyUpdate(url: string, data: unknown) {
        // A part that handles a stream alone returns true; shared streams fall through.
        let handled = false;
        for (const part of parts) handled = part.apply(url, data) || handled;
        if (handled) return;
        switch (url) {
          case 'status/slide':
            slideText = currentSlideText(data) ?? '';
            publishSlide();
            return;
          case 'status/layers':
            slideShowing = slideLayerShowing(data);
            publishSlide();
            return;
          case 'presentation/slide_index':
            return; // the slides deck reports it, with a slide count it trusts (decks.ts)
          case 'timer/system_time':
            return; // heartbeat only
          case 'timers':
            applyTimerList(data);
            return;
          case 'timers/current':
            for (const status of parseTimerStatuses(data)) applyTimer(status);
            return;
          case 'timer/video_countdown':
            applyVideoCountdown(data);
            return;
          case 'look/current':
            lookIndex = currentLookIndex(data);
            publishLook();
            // Looks have no stream. A live look beyond the list (which ends at the "modified"
            // index, the list's length) means the list is out of date.
            if (lookIndex !== undefined && lookIndex > looks.length) void refreshLists();
            return;
        }
        for (const screen of SCREENS) {
          if (url === screen.api && typeof data === 'boolean') {
            screenOn.set(screen.key, data);
            publishScreen(screen.key);
            return;
          }
        }
        for (const layer of LAYERS) {
          if (url === `transport/${layer.api}/current`) {
            transport.set(layer.key, parseTransportItem(data));
            publishTransport(layer.key);
            return;
          }
          if (url === `transport/${layer.api}/time`) {
            const ms = parseSeconds(data);
            if (ms === undefined) return;
            playheadMs.set(layer.key, ms);
            publishPlayhead(layer.key);
            return;
          }
        }
      }

      /** Read the lists that have no stream: looks, macros and clear groups. */
      async function loadLists() {
        const [lookList, macroList, groupList] = await Promise.all([
          tryGet('/v1/looks'),
          tryGet('/v1/macros'),
          tryGet('/v1/clear/groups'),
        ]);
        if (lookList !== undefined) looks = parseIdList(lookList);
        if (macroList !== undefined) macros = parseStyledList(macroList, 'macro');
        if (groupList !== undefined) clearGroups = parseStyledList(groupList, 'clear-group');
      }

      async function refreshLists() {
        const gen = generation;
        await Promise.all([loadLists(), ...parts.map((part) => part.refresh())]);
        if (gen !== generation || !ready) return;
        publishEntities();
        publishLook();
      }

      // --- the update stream ------------------------------------------------------------------

      async function openStream(gen: number) {
        let urls: string[] = [...streams];
        for (let attempt = 0; attempt < 2; attempt++) {
          const controller = new AbortController();
          stream = controller;
          const timeout = setTimeout(() => controller.abort(), t.requestTimeoutMs);
          const response = await fetch(`${base}/v1/status/updates`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(urls),
            signal: controller.signal,
          }).finally(() => clearTimeout(timeout));

          if (response.status === 400 && attempt === 0) {
            const rejected = parseRejectedUrls(await response.json().catch(() => null));
            const remaining = urls.filter((url) => !rejected.includes(url));
            if (rejected.length === 0 || remaining.length === 0) {
              throw new Error('ProPresenter refused the status update stream');
            }
            ctx.log('warn', `This ProPresenter can't stream ${rejected.join(', ')}; skipping`);
            urls = remaining;
            continue;
          }
          if (!response.ok || !response.body) {
            throw new Error(
              `ProPresenter refused the status update stream (HTTP ${response.status})`,
            );
          }
          void readStream(response.body, gen);
          return;
        }
      }

      async function readStream(body: ReadableStream<Uint8Array>, gen: number) {
        const parser = new UpdateStreamParser();
        const decoder = new TextDecoder();
        try {
          for await (const chunk of body) {
            if (gen !== generation) return;
            lastData = Date.now();
            const updates = parser.push(decoder.decode(chunk, { stream: true }), (raw) =>
              ctx.log(
                'warn',
                `Ignoring an update ProPresenter sent that isn't understood: ${raw.slice(0, 200)}`,
              ),
            );
            for (const update of updates) applyUpdate(update.url, update.data);
          }
          if (gen === generation) ctx.connectionLost('ProPresenter closed the status stream');
        } catch (error) {
          if (gen === generation) {
            ctx.connectionLost(`Status stream failed: ${(error as Error).message}`);
          }
        }
      }

      /** A silent stream may be a dead network; ask ProPresenter whether it's still there. */
      async function idleCheck(gen: number) {
        if (Date.now() - lastData < t.idleCheckMs) return;
        try {
          await request('GET', '/version');
          lastData = Date.now();
        } catch (error) {
          if (gen === generation) {
            ctx.connectionLost(`ProPresenter stopped answering: ${(error as Error).message}`);
          }
        }
      }

      // --- commands ---------------------------------------------------------------------------

      const send = api.send;

      const unsupported = (command: LocalCommand): never => {
        throw new DriverError(
          'unsupported',
          `${command.entity} can't ${command.capability}.${command.action}`,
        );
      };

      async function handleCommand(command: LocalCommand): Promise<void> {
        for (const part of parts) {
          const handled = part.command(command);
          if (handled) return handled;
        }
        const { entity, capability, action } = command;
        const id = (uuid: string) => encodeURIComponent(uuid);

        if (entity === 'next' || entity === 'previous') {
          if (capability !== 'trigger') return unsupported(command);
          return send('GET', `/v1/trigger/${entity}`);
        }
        const layer = CLEAR_LAYERS.find(([name]) => clearLayerKey(name) === entity);
        if (layer && capability === 'trigger') return send('GET', `/v1/clear/layer/${layer[0]}`);

        const group = clearGroups.find((g) => clearGroupKey(g.id.uuid) === entity);
        if (group && capability === 'trigger') {
          return send('GET', `/v1/clear/group/${id(group.id.uuid)}/trigger`);
        }
        const macro = macros.find((m) => macroKey(m.id.uuid) === entity);
        if (macro && capability === 'trigger') {
          return send('GET', `/v1/macro/${id(macro.id.uuid)}/trigger`);
        }

        if (entity === 'look' && command.capability === 'source-select') {
          const look = looks.find((l) => l.uuid === command.params.option);
          if (!look) throw new DriverError('invalid_params', 'ProPresenter has no such look');
          return send('GET', `/v1/look/${id(look.uuid)}/trigger`);
        }

        const screen = SCREENS.find((s) => s.key === entity);
        if (screen && command.capability === 'power') {
          let on: boolean;
          if (command.action === 'toggle') {
            const current = screenOn.get(screen.key);
            if (current === undefined) {
              throw new DriverError('unavailable', 'Screen state is not known yet');
            }
            on = !current;
          } else if (command.params.state === 'standby') {
            throw new DriverError('invalid_params', 'Screens can only be turned on or off');
          } else {
            on = command.params.state === 'on';
          }
          return send('PUT', `/v1/${screen.api}`, on);
        }

        const media = LAYERS.find((l) => l.key === entity);
        if (media && capability === 'transport') {
          if (action === 'play' || action === 'pause') {
            return send('GET', `/v1/transport/${media.api}/${action}`);
          }
          if (action === 'next' || action === 'previous') {
            return send('GET', `/v1/trigger/${media.trigger}/${action}`);
          }
          return unsupported(command);
        }

        const timer = [...timers.values()].find((tm) => timerKey(tm.id.uuid) === entity);
        if (timer && command.capability === 'clock') {
          if (command.action === 'setDuration') {
            if (timer.kind !== 'countdown') {
              throw new DriverError('unsupported', 'Only countdown timers have a duration');
            }
            return send('PUT', `/v1/timer/${id(timer.id.uuid)}`, {
              id: timer.id,
              allows_overrun: timer.allowsOverrun,
              countdown: { duration: Math.round(command.params.ms / 1000) },
            });
          }
          return send('GET', `/v1/timer/${id(timer.id.uuid)}/${command.action}`);
        }

        return unsupported(command);
      }

      // --- lifecycle --------------------------------------------------------------------------

      async function init(config: DeviceConfig) {
        const gen = ++generation;
        base = `http://${formatHost(String(config.host))}:${Number(config.port)}`;

        let version;
        try {
          version = parseVersion(await request('GET', '/version'));
        } catch (error) {
          if (error instanceof HttpError && error.status === 404) {
            throw new Error(
              'ProPresenter answered, but its network API is off (Settings > Network)',
              { cause: error },
            );
          }
          throw error;
        }
        if (!version) throw new Error("That address answered, but it isn't ProPresenter");
        if (version.apiVersion !== 'v1') {
          ctx.updateStatus(
            'unknown_warning',
            `ProPresenter API ${version.apiVersion}; this driver was written for v1`,
          );
        }
        ctx.log(
          'info',
          `Connected to ${version.hostDescription || 'ProPresenter'} (${version.name})`,
        );

        const [timerList] = await Promise.all([
          tryGet('/v1/timers'),
          loadLists(),
          ...parts.map((part) => part.load()),
        ]);
        if (gen !== generation) return;
        if (timerList !== undefined) applyTimerList(timerList);
        ready = true;
        publishEntities();
        for (const part of parts) part.publish();
        publishLook();
        for (const screen of SCREENS) publishScreen(screen.key);
        for (const layer of LAYERS) publishTransport(layer.key);

        // Initial state, in case the stream only sends changes.
        await Promise.all(
          STREAMS.filter((url) => url !== 'timers' && url !== 'timer/system_time').map(
            async (url) => {
              const data = await tryGet(`/v1/${url}`);
              if (data !== undefined && gen === generation) applyUpdate(url, data);
            },
          ),
        );

        await openStream(gen);
        lastData = Date.now();
        intervals.push(setInterval(() => void idleCheck(gen), t.idleCheckMs));
        intervals.push(setInterval(() => void refreshLists(), t.listRefreshMs));
        for (const interval of intervals) interval.unref();
      }

      return {
        init,
        async destroy() {
          generation++;
          ready = false;
          stream?.abort();
          stream = undefined;
          for (const interval of intervals.splice(0)) clearInterval(interval);
          clearTimeout(countdownStall);
          timers = new Map();
          looks = [];
          lookIndex = undefined;
          macros = [];
          clearGroups = [];
          entitySignature = '';
          screenOn.clear();
          slideText = '';
          slideShowing = undefined;
          transport.clear();
          playheadMs.clear();
          clocks.clear();
          timerStatus.clear();
          countdownMs = undefined;
          for (const part of parts) part.reset();
        },
        handleCommand,
        handleBrowse: (request) => library.browse(request),
        fetchAsset: (path) => library.fetchAsset(path),
      };
    },
  });
}

/** IPv6 literals need brackets in a URL. */
function formatHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

export default createProPresenterDriver();
