/**
 * ProPresenter 7 network API: parsing and helpers, kept pure so they can be tested.
 *
 * Source: Renewed Vision's OpenAPI document for the ProPresenter API, version 1.0
 * (https://openapi.propresenter.com/, fetched December 2026). Everything below follows that
 * document. Where the document is incomplete or contradicts itself, the code says so and
 * accepts every documented form rather than guessing at one:
 *
 * - The streaming format is described loosely ("each update is separated by a CRLF pair"), so
 *   updates are split by scanning for complete JSON objects, whatever whitespace separates them.
 * - Timer `state` is documented as stopped/running/complete/overrunning/overran, but the
 *   example shows `overrun`. All are accepted.
 * - Timer `time` is documented as "00:00:01.00" and shown as "00:00:01". Both are accepted.
 * - The `{uuid, name, index}` identifier is shown with `id` in place of `uuid` in the clear
 *   group example. Both are accepted.
 *
 * Checked against ProPresenter 22.0.1 (Windows): updates are JSON objects each followed by
 * CRLF CRLF, and current values are sent when the stream opens. Timer times had no fraction, and
 * only the `running` and `stopped` states were seen. TODO(verify on ProPresenter): `complete`,
 * `overrunning`, `overran` and the `overrun` of the example.
 */

/** ProPresenter's identifier for timers, looks, macros, clear groups and presentations. */
export interface ItemId {
  uuid: string;
  name: string;
  index: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseItemId(value: unknown): ItemId | undefined {
  if (!isObject(value)) return undefined;
  const uuid = typeof value.uuid === 'string' ? value.uuid : value.id;
  if (typeof uuid !== 'string' || uuid === '') return undefined;
  return {
    uuid,
    name: typeof value.name === 'string' ? value.name : '',
    index: typeof value.index === 'number' ? value.index : -1,
  };
}

/** Items of a list response (`/v1/macros`, `/v1/clear/groups`, `/v1/looks`) that carry an `id`. */
export function parseIdList(value: unknown): ItemId[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const id = isObject(item) ? parseItemId(item.id) : undefined;
    return id ? [id] : [];
  });
}

/**
 * Turn a ProPresenter UUID into an entity key segment. UUIDs are hex and dashes, so
 * lowercasing is enough; anything else is reduced to the allowed characters.
 */
export function keySegment(uuid: string): string {
  return uuid.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
}

// --- streaming --------------------------------------------------------------------------------

/** One update from `POST /v1/status/updates`: the URL that changed and its new data. */
export interface StatusUpdate {
  url: string;
  data: unknown;
}

/**
 * Splits the update stream into complete JSON objects. It tracks brace depth and strings
 * rather than relying on the CRLF separators, which the API document describes loosely.
 */
export class UpdateStreamParser {
  #buffer = '';

  /** Feed text; returns the updates completed by it. Malformed objects are reported, then dropped. */
  push(text: string, onMalformed?: (raw: string) => void): StatusUpdate[] {
    this.#buffer += text;
    const updates: StatusUpdate[] = [];
    let start = -1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let consumed = 0;

    for (let i = 0; i < this.#buffer.length; i++) {
      const ch = this.#buffer[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        if (depth > 0) inString = true;
      } else if (ch === '{') {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === '}' && depth > 0) {
        depth--;
        if (depth === 0) {
          const raw = this.#buffer.slice(start, i + 1);
          consumed = i + 1;
          const update = parseUpdate(raw);
          if (update) updates.push(update);
          else onMalformed?.(raw);
        }
      } else if (depth === 0) {
        consumed = i + 1; // whitespace or stray text between updates
      }
    }

    this.#buffer = this.#buffer.slice(consumed);
    // An object that never closes would grow without bound; 4 MiB is far beyond any update.
    if (this.#buffer.length > 4 * 1024 * 1024) {
      onMalformed?.(this.#buffer.slice(0, 200));
      this.#buffer = '';
    }
    return updates;
  }
}

function parseUpdate(raw: string): StatusUpdate | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (!isObject(value) || typeof value.url !== 'string') return undefined;
    return { url: normalizeUrl(value.url), data: value.data };
  } catch {
    return undefined;
  }
}

/** "/v1/timers/current" and "timers/current" both become "timers/current". */
export function normalizeUrl(url: string): string {
  return url.replace(/^\/?(v1\/)?/, '').replace(/\?.*$/, '');
}

/**
 * The streams the driver subscribes to, as `POST /v1/status/updates` takes them.
 * `presentation/current` is listed in the API document's set of streamable URLs, but no
 * such endpoint exists; `presentation/slide_index` carries the presentation name we need.
 */
export const STREAMS = [
  'status/slide',
  'presentation/slide_index',
  'timers',
  'timers/current',
  'timer/video_countdown',
  'look/current',
  'status/audience_screens',
  'status/stage_screens',
  'transport/presentation/current',
  'transport/presentation/time',
  'transport/audio/current',
  'transport/audio/time',
  // Ticks every second: the driver's sign that the stream is alive.
  'timer/system_time',
  'status/layers',
] as const;

/**
 * A 400 from `/v1/status/updates` lists the URLs it rejected (API document: "The response body
 * contains a list of URLs that were not valid"). Older ProPresenter versions may lack some.
 */
export function parseRejectedUrls(body: unknown): string[] {
  return Array.isArray(body)
    ? body.filter((u): u is string => typeof u === 'string').map(normalizeUrl)
    : [];
}

// --- timers -----------------------------------------------------------------------------------

export type TimerKind = 'countdown' | 'count_down_to_time' | 'elapsed';

export interface TimerConfig {
  id: ItemId;
  kind: TimerKind;
  allowsOverrun: boolean;
  /** Countdown length, or an elapsed timer's end minus start, in milliseconds. */
  durationMs?: number;
}

/** One item of `GET /v1/timers`. */
export function parseTimerConfig(value: unknown): TimerConfig | undefined {
  if (!isObject(value)) return undefined;
  const id = parseItemId(value.id);
  if (!id) return undefined;
  const allowsOverrun = value.allows_overrun === true;
  if (isObject(value.countdown)) {
    const duration = value.countdown.duration;
    return {
      id,
      kind: 'countdown',
      allowsOverrun,
      ...(typeof duration === 'number' ? { durationMs: duration * 1000 } : {}),
    };
  }
  if (isObject(value.count_down_to_time)) return { id, kind: 'count_down_to_time', allowsOverrun };
  if (isObject(value.elapsed)) {
    const { start_time: start, end_time: end } = value.elapsed;
    return {
      id,
      kind: 'elapsed',
      allowsOverrun,
      ...(typeof start === 'number' && typeof end === 'number' && end >= start
        ? { durationMs: (end - start) * 1000 }
        : {}),
    };
  }
  return undefined;
}

export function parseTimerConfigs(value: unknown): TimerConfig[] {
  return Array.isArray(value)
    ? value.flatMap((item) => {
        const timer = parseTimerConfig(item);
        return timer ? [timer] : [];
      })
    : [];
}

export type TimerRunState = 'stopped' | 'running' | 'complete' | 'overrunning' | 'overran';

export interface TimerStatus {
  id: ItemId;
  ms: number;
  state: TimerRunState;
}

/**
 * Parse ProPresenter's time text, e.g. "00:04:59", "00:00:01.00" or "-00:00:02", into
 * milliseconds. The fraction is read as a decimal fraction of a second.
 */
export function parseTimeText(text: unknown): number | undefined {
  if (typeof text !== 'string') return undefined;
  const match = /^\s*(-)?(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)\s*$/.exec(text);
  if (!match) return undefined;
  const [, sign, h, m, s] = match;
  const ms = Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000);
  return sign ? -ms : ms;
}

function parseRunState(value: unknown): TimerRunState | undefined {
  switch (value) {
    case 'stopped':
    case 'running':
    case 'complete':
    case 'overrunning':
    case 'overran':
      return value;
    case 'overrun': // shown in the API document's example, not in its list of states
      return 'overrunning';
    default:
      return undefined;
  }
}

/** One item of `GET /v1/timers/current`. */
export function parseTimerStatus(value: unknown): TimerStatus | undefined {
  if (!isObject(value)) return undefined;
  const id = parseItemId(value.id);
  const ms = parseTimeText(value.time);
  const state = parseRunState(value.state);
  if (!id || ms === undefined || !state) return undefined;
  return { id, ms, state };
}

export function parseTimerStatuses(value: unknown): TimerStatus[] {
  return Array.isArray(value)
    ? value.flatMap((item) => {
        const status = parseTimerStatus(item);
        return status ? [status] : [];
      })
    : [];
}

/** Whether ProPresenter's timer is moving, and whether it has passed its end. */
export function timerMotion(state: TimerRunState): { running: boolean; overrun: boolean } {
  return {
    running: state === 'running' || state === 'overrunning',
    overrun: state === 'overrunning' || state === 'overran',
  };
}

// --- looks, slides, screens, transport ----------------------------------------------------------

/**
 * `GET /v1/look/current` gives the live look's index in the `GET /v1/looks` list, or the list's
 * length when the live look has been modified and matches none of them.
 */
export function currentLookIndex(value: unknown): number | undefined {
  if (!isObject(value)) return undefined;
  return parseItemId(value.id)?.index;
}

export interface SlideIndex {
  presentation: string;
  index: number;
  /** Not in the API document; ProPresenter 22 sends it. */
  total?: number;
}

/** `GET /v1/presentation/slide_index`; `undefined` when no presentation is active. */
export function parseSlideIndex(value: unknown): SlideIndex | undefined {
  if (!isObject(value) || !isObject(value.presentation_index)) return undefined;
  const { index, presentation_id: id, total_cues: total } = value.presentation_index;
  const presentation = parseItemId(id);
  if (typeof index !== 'number' || !presentation) return undefined;
  return {
    presentation: presentation.name,
    index,
    ...(typeof total === 'number' && total > 0 ? { total } : {}),
  };
}

/** `GET /v1/status/slide`: the current slide's text, or `undefined` if there is none. */
export function currentSlideText(value: unknown): string | undefined {
  if (!isObject(value) || !isObject(value.current)) return undefined;
  // Slide text mixes \n and \r\n line breaks (seen on ProPresenter 22).
  return typeof value.current.text === 'string'
    ? value.current.text.replace(/\r\n?/g, '\n')
    : undefined;
}

export interface TransportItem {
  playing: boolean;
  name: string;
  artist?: string;
  durationMs?: number;
}

/**
 * `GET /v1/transport/{layer}/current`. The document lists `length` as required but describes
 * a `duration` property, so both are read.
 */
export function parseTransportItem(value: unknown): TransportItem | undefined {
  if (!isObject(value)) return undefined;
  if (typeof value.is_playing !== 'boolean') return undefined;
  // ProPresenter 22 answers an empty layer with an empty item rather than nothing.
  if (value.uuid === '' && value.name === '' && !value.is_playing) return undefined;
  const duration = typeof value.duration === 'number' ? value.duration : value.length;
  return {
    playing: value.is_playing,
    name: typeof value.name === 'string' ? value.name : '',
    ...(typeof value.artist === 'string' && value.artist !== '' ? { artist: value.artist } : {}),
    ...(typeof duration === 'number' && duration >= 0 ? { durationMs: duration * 1000 } : {}),
  };
}

/**
 * `GET /v1/status/layers`: whether the slide layer is showing. Clearing the slide layer leaves
 * `status/slide` reporting the cleared slide (seen on ProPresenter 22), so this decides whether
 * there is a current slide at all.
 */
export function slideLayerShowing(value: unknown): boolean | undefined {
  if (!isObject(value)) return undefined;
  return typeof value.slide === 'boolean' ? value.slide : undefined;
}

/** `GET /v1/transport/{layer}/time`: seconds, as a number. */
export function parseSeconds(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value * 1000 : undefined;
}

/** The layers `GET /v1/clear/layer/{layer}` accepts, with the names panels show. */
export const CLEAR_LAYERS = [
  ['slide', 'Clear slide'],
  ['media', 'Clear media'],
  ['audio', 'Clear audio'],
  ['props', 'Clear props'],
  ['messages', 'Clear messages'],
  ['announcements', 'Clear announcements'],
  ['video_input', 'Clear video input'],
] as const;

/** The value of `GET /version`, the one endpoint whose shape the document promises to keep. */
export interface VersionInfo {
  name: string;
  hostDescription: string;
  apiVersion: string;
}

export function parseVersion(value: unknown): VersionInfo | undefined {
  if (!isObject(value)) return undefined;
  const { name, host_description: host, api_version: api } = value;
  if (typeof api !== 'string') return undefined;
  return {
    name: typeof name === 'string' ? name : '',
    hostDescription: typeof host === 'string' ? host : '',
    apiVersion: api,
  };
}
