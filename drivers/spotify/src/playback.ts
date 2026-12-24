/**
 * Reading Spotify's answers: the playback state (`GET /v1/me/player`), devices, playlists and
 * tracks, and turning Spotify's picture addresses into asset paths the server proxies.
 *
 * Field names follow the Web API reference as of the February 2026 changes, where a playlist's
 * `tracks` became `items` and a playlist entry's `track` became `item`. The older names are read
 * too, in case an app still gets them.
 */
import type { RepeatMode } from '@enlighten/core';

export interface SpotifyDevice {
  id: string;
  name: string;
  type: string;
  active: boolean;
  /** 0–100, when the device reports it. */
  volume?: number;
  supportsVolume: boolean;
  /** Spotify won't take commands for it (some speakers and TVs). */
  restricted: boolean;
}

export interface Track {
  id: string;
  uri: string;
  title: string;
  artist: string;
  album?: string;
  durationMs: number;
  image?: string;
}

export interface Playback {
  playing: boolean;
  progressMs: number;
  shuffle: boolean;
  repeat: RepeatMode;
  device?: SpotifyDevice;
  track?: Track;
  /** What it plays from, e.g. `{ type: 'playlist', id }`. */
  context?: { type: string; id: string };
}

export interface Playlist {
  id: string;
  name: string;
  /** How many tracks, when Spotify says. */
  count?: number;
  image?: string;
  owner?: string;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;
const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** Spotify ids are base-62; device ids are hex. Nothing that could change a URL's shape. */
export const SPOTIFY_ID = /^[A-Za-z0-9]{1,64}$/;

// --- pictures -------------------------------------------------------------------------------

/**
 * Where Spotify's pictures are. An asset path is `img/<host index>/<path>`, so a panel can
 * only ever make the driver fetch from these hosts.
 */
export const IMAGE_HOSTS = [
  'i.scdn.co',
  'mosaic.scdn.co',
  'image-cdn-ak.spotifycdn.com',
  'image-cdn-fa.spotifycdn.com',
  'thisis-images.spotifycdn.com',
];
const SEGMENT = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,200}$/;

/** The asset path for a picture address, if it is on a known host. */
export function imagePath(url: string | undefined): string | undefined {
  if (!url) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const host = IMAGE_HOSTS.indexOf(parsed.hostname);
  if (parsed.protocol !== 'https:' || host < 0 || parsed.search) return undefined;
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0 || !segments.every((s) => SEGMENT.test(s))) return undefined;
  return `img/${host}/${segments.join('/')}`;
}

/** The address of an asset path made by `imagePath`, or undefined if it isn't one. */
export function imageUrl(path: string): string | undefined {
  const [kind, host, ...segments] = path.split('/');
  const hostname = IMAGE_HOSTS[Number(host)];
  if (kind !== 'img' || !/^\d{1,2}$/.test(host ?? '') || !hostname || segments.length === 0) {
    return undefined;
  }
  if (!segments.every((s) => SEGMENT.test(s))) return undefined;
  return `https://${hostname}/${segments.join('/')}`;
}

/** The picture closest to `want` px wide (Spotify lists several sizes), as an asset path. */
export function pickImage(images: unknown, want = 300): string | undefined {
  if (!Array.isArray(images)) return undefined;
  const sized = images
    .filter(isObject)
    .map((i) => ({ url: str(i.url), width: num(i.width) ?? want }))
    .filter((i) => i.url !== undefined);
  sized.sort((a, b) => Math.abs(a.width - want) - Math.abs(b.width - want));
  for (const image of sized) {
    const path = imagePath(image.url);
    if (path) return path;
  }
  return undefined;
}

// --- devices ----------------------------------------------------------------------------------

export function parseDevice(value: unknown): SpotifyDevice | undefined {
  if (!isObject(value)) return undefined;
  const id = str(value.id);
  if (!id || !SPOTIFY_ID.test(id)) return undefined;
  const volume = num(value.volume_percent);
  return {
    id,
    name: str(value.name) ?? 'Spotify device',
    type: str(value.type) ?? 'Unknown',
    active: value.is_active === true,
    ...(volume === undefined ? {} : { volume }),
    supportsVolume: value.supports_volume !== false && volume !== undefined,
    restricted: value.is_restricted === true,
  };
}

/** `GET /v1/me/player/devices`. */
export function parseDevices(value: unknown): SpotifyDevice[] {
  const list = isObject(value) && Array.isArray(value.devices) ? value.devices : [];
  return list.flatMap((d) => parseDevice(d) ?? []);
}

// --- tracks and playback ----------------------------------------------------------------------

/** A track or a podcast episode, as found in playback, playlists and search. */
export function parseTrack(value: unknown): Track | undefined {
  if (!isObject(value)) return undefined;
  const id = str(value.id);
  const title = str(value.name);
  if (!id || !SPOTIFY_ID.test(id) || !title) return undefined;
  const type = str(value.type) ?? 'track';
  const artists = Array.isArray(value.artists)
    ? value.artists.flatMap((a) => (isObject(a) && str(a.name)) || [])
    : [];
  const album = isObject(value.album) ? value.album : undefined;
  const show = isObject(value.show) ? value.show : undefined;
  const image = pickImage(album?.images ?? value.images ?? show?.images);
  const albumName = str(album?.name) ?? str(show?.name);
  return {
    id,
    uri: str(value.uri) ?? `spotify:${type}:${id}`,
    title,
    artist: artists.join(', ') || str(show?.publisher) || str(show?.name) || '',
    ...(albumName ? { album: albumName } : {}),
    durationMs: num(value.duration_ms) ?? 0,
    ...(image ? { image } : {}),
  };
}

const REPEAT: Record<string, RepeatMode> = { off: 'off', context: 'all', track: 'one' };

/** `GET /v1/me/player`; nothing (204) when no device is active. */
export function parsePlayback(value: unknown): Playback | undefined {
  if (!isObject(value)) return undefined;
  const device = parseDevice(value.device);
  const track = parseTrack(value.item);
  const context = isObject(value.context) ? value.context : undefined;
  const contextType = str(context?.type);
  const contextId = str(context?.uri)?.split(':').at(-1);
  return {
    playing: value.is_playing === true,
    progressMs: Math.max(0, num(value.progress_ms) ?? 0),
    shuffle: value.shuffle_state === true,
    repeat: REPEAT[str(value.repeat_state) ?? 'off'] ?? 'off',
    ...(device ? { device } : {}),
    ...(track ? { track } : {}),
    ...(contextType && contextId && SPOTIFY_ID.test(contextId)
      ? { context: { type: contextType, id: contextId } }
      : {}),
  };
}

export const SPOTIFY_REPEAT: Record<RepeatMode, string> = {
  off: 'off',
  all: 'context',
  one: 'track',
};

// --- playlists --------------------------------------------------------------------------------

export function parsePlaylist(value: unknown): Playlist | undefined {
  if (!isObject(value)) return undefined;
  const id = str(value.id);
  if (!id || !SPOTIFY_ID.test(id)) return undefined;
  const items = isObject(value.items) ? value.items : isObject(value.tracks) ? value.tracks : {};
  const count = num(items.total);
  const image = pickImage(value.images);
  const owner = isObject(value.owner) ? str(value.owner.display_name) : undefined;
  return {
    id,
    name: str(value.name) ?? 'Untitled playlist',
    ...(count === undefined ? {} : { count }),
    ...(image ? { image } : {}),
    ...(owner ? { owner } : {}),
  };
}

/** A page of playlists (`/v1/me/playlists`, or `playlists` in a search). */
export function parsePlaylistPage(value: unknown): { playlists: Playlist[]; next: boolean } {
  const items = isObject(value) && Array.isArray(value.items) ? value.items : [];
  return {
    playlists: items.flatMap((p) => parsePlaylist(p) ?? []),
    next: isObject(value) && typeof value.next === 'string',
  };
}

/** A page of a playlist's entries (`/v1/playlists/{id}/items`); local files are skipped. */
export function parsePlaylistItems(value: unknown): { tracks: Track[]; next: boolean } {
  const items = isObject(value) && Array.isArray(value.items) ? value.items : [];
  return {
    tracks: items.flatMap((entry) => {
      if (!isObject(entry) || entry.is_local === true) return [];
      return parseTrack(entry.item ?? entry.track) ?? [];
    }),
    next: isObject(value) && typeof value.next === 'string',
  };
}

/** A page of tracks (`tracks` in a search). */
export function parseTrackPage(value: unknown): Track[] {
  const items = isObject(value) && Array.isArray(value.items) ? value.items : [];
  return items.flatMap((t) => parseTrack(t) ?? []);
}

/** "3:05" or "1:02:03". */
export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
