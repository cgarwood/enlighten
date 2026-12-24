/**
 * Browsing Spotify for the music library widget: the account's playlists, a playlist's
 * tracks, and search (songs and playlists), in the shared browse shape (see core's browse.ts).
 *
 * Paths:
 * - `null`: the account's playlists
 * - `playlist:<id>`: its tracks; firing it plays the playlist from the start
 * - `track:<playlist>:<track>`: fires the playlist from that track
 * - `song:<track>`: a search result; fires that one song
 */
import { DriverError, type BrowseItem, type BrowseResult } from '@enlighten/core';
import type { SpotifyApi } from './api.ts';
import {
  parsePlaylist,
  parsePlaylistItems,
  parsePlaylistPage,
  parseTrackPage,
  SPOTIFY_ID,
  type Playback,
  type Playlist,
  type Track,
} from './playback.ts';

/** How long a playlist's tracks are kept before they are read again. */
const CACHE_MS = 60_000;
const MAX_PLAYLISTS = 200;
const MAX_TRACKS = 1_000;
/** Spotify's largest page for search since February 2026. */
const SEARCH_LIMIT = 10;
export const SEARCH_PLACEHOLDER = 'Songs, artists, playlists';

/** What `PUT /v1/me/player/play` takes. */
export interface PlayBody {
  context_uri?: string;
  uris?: string[];
  offset?: { uri: string };
}

const notFound = () => new DriverError('not_found', 'That is no longer on Spotify');

function parsePath(path: string): { kind: string; ids: string[] } {
  const [kind = '', ...ids] = path.split(':');
  if (ids.length === 0 || !ids.every((id) => SPOTIFY_ID.test(id))) throw notFound();
  return { kind, ids };
}

const songs = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`;

export class Library {
  readonly #api: SpotifyApi;
  readonly #now: () => number;
  #playlists: Playlist[] = [];
  #tracks = new Map<string, { at: number; tracks: Track[] }>();

  constructor(api: SpotifyApi, now: () => number = Date.now) {
    this.#api = api;
    this.#now = now;
  }

  get playlists(): readonly Playlist[] {
    return this.#playlists;
  }

  /** Read the account's playlists. */
  async loadPlaylists(): Promise<Playlist[]> {
    const all: Playlist[] = [];
    for (let offset = 0; offset < MAX_PLAYLISTS; offset += 50) {
      const page = parsePlaylistPage(
        await this.#api.request('GET', '/me/playlists', { query: { limit: 50, offset } }),
      );
      all.push(...page.playlists);
      if (!page.next) break;
    }
    this.#playlists = all;
    return all;
  }

  clear(): void {
    this.#playlists = [];
    this.#tracks.clear();
  }

  async #playlist(id: string): Promise<Playlist> {
    const known = this.#playlists.find((p) => p.id === id);
    if (known) return known;
    const playlist = parsePlaylist(await this.#read(`/playlists/${id}`));
    if (!playlist) throw notFound();
    return playlist;
  }

  async #trackList(id: string): Promise<Track[]> {
    const cached = this.#tracks.get(id);
    if (cached && this.#now() - cached.at < CACHE_MS) return cached.tracks;
    const tracks: Track[] = [];
    for (let offset = 0; offset < MAX_TRACKS; offset += 100) {
      const page = parsePlaylistItems(
        await this.#read(`/playlists/${id}/items`, { limit: 100, offset }),
      );
      tracks.push(...page.tracks);
      if (!page.next) break;
    }
    this.#tracks.set(id, { at: this.#now(), tracks });
    return tracks;
  }

  /** A read where a 404 means the thing is gone. */
  async #read(path: string, query?: Record<string, number | string>): Promise<unknown> {
    try {
      return await this.#api.request('GET', path, query ? { query } : {});
    } catch (error) {
      if ((error as { status?: number }).status === 404) throw notFound();
      throw error;
    }
  }

  // --- browsing -----------------------------------------------------------------------------

  async browse(
    path: string | null,
    query: string | undefined,
    playing: Playback | undefined,
  ): Promise<BrowseResult> {
    const search = { placeholder: SEARCH_PLACEHOLDER };
    if (query) return { ...(await this.#search(query, playing)), path, parent: path, search };

    if (path === null) {
      const playlists = await this.loadPlaylists();
      return {
        path,
        title: 'Spotify',
        search,
        items: [
          { path: 'header:playlists', label: 'Your playlists', header: true },
          ...playlists.map((p) => this.#playlistItem(p, playing)),
        ],
      };
    }

    const { kind, ids } = parsePath(path);
    if (kind === 'playlist' && ids.length === 1) {
      const id = ids[0]!;
      const [playlist, tracks] = await Promise.all([this.#playlist(id), this.#trackList(id)]);
      const minutes = Math.round(tracks.reduce((sum, t) => sum + t.durationMs, 0) / 60_000);
      return {
        path,
        title: playlist.name,
        parent: null,
        kind: 'Playlist',
        detail: `${songs(tracks.length)} · ${minutes} min`,
        ...(playlist.image ? { image: playlist.image } : {}),
        fire: true,
        search,
        items: tracks.map((t) => this.#trackItem(`track:${id}:${t.id}`, t, playing)),
      };
    }
    throw notFound();
  }

  async #search(query: string, playing: Playback | undefined) {
    const data = (await this.#api.request('GET', '/search', {
      query: { q: query, type: 'track,playlist', limit: SEARCH_LIMIT },
    })) as { tracks?: unknown; playlists?: unknown } | undefined;
    const tracks = parseTrackPage(data?.tracks);
    const { playlists } = parsePlaylistPage(data?.playlists);
    const items: BrowseItem[] = [
      ...playlists.map((p) => ({ ...this.#playlistItem(p, playing), group: 'Playlists' })),
      ...tracks.map((t) => ({ ...this.#trackItem(`song:${t.id}`, t, playing), group: 'Songs' })),
    ];
    return {
      title: `“${query}”`,
      kind: 'Search',
      detail: `${songs(tracks.length)} · ${playlists.length} ${playlists.length === 1 ? 'playlist' : 'playlists'}`,
      query,
      items,
    };
  }

  #playlistItem(p: Playlist, playing: Playback | undefined): BrowseItem {
    const active = playing?.context?.type === 'playlist' && playing.context.id === p.id;
    return {
      path: `playlist:${p.id}`,
      label: p.name,
      ...(p.count === undefined ? {} : { detail: songs(p.count) }),
      ...(p.image ? { image: p.image } : {}),
      folder: true,
      fire: true,
      ...(active ? { active: true } : {}),
    };
  }

  #trackItem(path: string, t: Track, playing: Playback | undefined): BrowseItem {
    return {
      path,
      label: t.title,
      ...(t.artist ? { detail: t.artist } : {}),
      ...(t.durationMs ? { durationMs: t.durationMs } : {}),
      fire: true,
      ...(playing?.track?.id === t.id ? { active: true } : {}),
    };
  }

  // --- playing --------------------------------------------------------------------------------

  /** What to send to start playing a browse path. */
  playBody(path: string): PlayBody {
    const { kind, ids } = parsePath(path);
    if (kind === 'playlist' && ids.length === 1) {
      return { context_uri: `spotify:playlist:${ids[0]}` };
    }
    if (kind === 'track' && ids.length === 2) {
      return {
        context_uri: `spotify:playlist:${ids[0]}`,
        offset: { uri: `spotify:track:${ids[1]}` },
      };
    }
    if (kind === 'song' && ids.length === 1) return { uris: [`spotify:track:${ids[0]}`] };
    throw new DriverError('invalid_params', 'That can’t be played');
  }
}
