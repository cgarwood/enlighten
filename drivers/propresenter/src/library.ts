/**
 * Browsing ProPresenter's content, one level at a time, and its thumbnails.
 *
 * | Entity          | Levels                                                      |
 * | --------------- | ----------------------------------------------------------- |
 * | `library`       | libraries → presentations → slides                          |
 * | `playlists`     | folders → playlists → items → slides                        |
 * | `media-library` | folders → media playlists → items                           |
 * | `audio-library` | folders → audio playlists → items                           |
 *
 * Paths are colon-separated, starting with what they name:
 *
 * - `lib:<library>`, `pres:<library>:<presentation>`, `slide:<library>:<presentation>:<i>`
 * - `folder:<uuid>`, `pl:<playlist>`, `item:<playlist>:<index>:<item>`,
 *   `cue:<playlist>:<index>:<item>:<i>`
 * - `media:<playlist>:<item>` (media and audio)
 *
 * The audio bin follows the shared music shape (see core's browse.ts), so the music library
 * widget can use it beside Spotify: items carry the artist in `detail` and their `durationMs`,
 * an audio playlist can be played whole (its first item), and it can be searched by name or
 * artist across every audio playlist.
 *
 * A playlist item is named by index and UUID: triggering goes by index, and the UUID lets the
 * driver refuse when the playlist was edited since the panel read it.
 *
 * Slides of a library presentation count in its library-default arrangement; slides of a
 * playlist item in the item's arrangement (see content.ts).
 */
import {
  DriverError,
  type BrowseItem,
  type BrowseResult,
  type DriverAsset,
  type LocalBrowseRequest,
  type LocalCommand,
  type LocalEntityDefinition,
} from '@enlighten/core';
import type { Part, PartContext } from './api.ts';
import {
  findPlaylist,
  formatDuration,
  orderedSlides,
  parseMediaItems,
  parsePlaylist,
  parsePlaylistTree,
  parsePresentation,
  resolveArrangement,
  slideLabel,
  contentVersion,
  type PlaylistNode,
  type Presentation,
} from './content.ts';
import { parseItemId, type ItemId } from './protocol.ts';

type Tree = 'playlists' | 'media-library' | 'audio-library';

const ENTITIES: LocalEntityDefinition[] = [
  { key: 'library', name: 'Library', capabilities: { browse: {} } },
  { key: 'playlists', name: 'Playlists', capabilities: { browse: {} } },
  { key: 'media-library', name: 'Media', capabilities: { browse: {} } },
  { key: 'audio-library', name: 'Audio', capabilities: { browse: {} } },
];

const TREE_LISTS: Record<Tree, { list: string; one: string; title: string }> = {
  playlists: { list: '/v1/playlists', one: '/v1/playlist', title: 'Playlists' },
  'media-library': { list: '/v1/media/playlists', one: '/v1/media/playlist', title: 'Media' },
  'audio-library': { list: '/v1/audio/playlists', one: '/v1/audio/playlist', title: 'Audio' },
};

/** The types a media item can have. The API doesn't say whether a video loops. */
const MEDIA_KINDS = ['video', 'image', 'audio'] as const;

/** ProPresenter's media and audio playlists answer at most 100 items per request. */
const PAGE = 100;
const MAX_ITEMS = 5_000;

/** Audio playlists read for one search, at most. */
const MAX_SEARCHED_PLAYLISTS = 50;

/** UUIDs and indexes only: nothing that could change the shape of a URL. */
const SAFE = /^[A-Za-z0-9_-]{1,100}$/;
const INDEX = /^\d{1,6}$/;

const notFound = (what = 'That is no longer in ProPresenter') => new DriverError('not_found', what);
const e = encodeURIComponent;

/** Split a path into its kind and parts, checking every part is a UUID or an index. */
function parsePath(path: string): { kind: string; parts: string[] } {
  const [kind = '', ...parts] = path.split(':');
  if (parts.length === 0 || parts.some((p) => !SAFE.test(p))) throw notFound('No such item');
  return { kind, parts };
}

export class Library implements Part {
  readonly streams = [] as const;
  readonly #ctx: PartContext;
  /** The presentation live on screen, to mark it in lists. */
  liveUuid: () => string | undefined = () => undefined;
  /** The name of the audio playing, to mark it in the audio bin. */
  playingAudio: () => string | undefined = () => undefined;

  constructor(ctx: PartContext) {
    this.#ctx = ctx;
  }

  entities() {
    return ENTITIES;
  }
  async load() {}
  async refresh() {}
  publish() {}
  apply() {
    return false;
  }
  reset() {}

  async #get(path: string): Promise<unknown> {
    try {
      return await this.#ctx.api.request('GET', path);
    } catch (error) {
      if ((error as { status?: number }).status === 404) throw notFound();
      if (error instanceof DriverError) throw error;
      throw new DriverError(
        'unavailable',
        `Can't read that from ProPresenter: ${(error as Error).message}`,
      );
    }
  }

  async #presentation(uuid: string): Promise<Presentation> {
    const presentation = parsePresentation(await this.#get(`/v1/presentation/${e(uuid)}`));
    if (!presentation) throw notFound();
    return presentation;
  }

  // --- browsing ---------------------------------------------------------------------------

  async browse(request: LocalBrowseRequest): Promise<BrowseResult> {
    const { entity, path } = request;
    if (entity === 'library') return this.#browseLibrary(path);
    if (entity === 'audio-library' && request.query) return this.#searchAudio(path, request.query);
    if (entity === 'playlists' || entity === 'media-library' || entity === 'audio-library') {
      return this.#browseTree(entity, path);
    }
    throw new DriverError('unsupported', `${entity} can't be browsed`);
  }

  async #browseLibrary(path: string | null): Promise<BrowseResult> {
    if (path === null) {
      const libraries = this.#ids(await this.#get('/v1/libraries'));
      return {
        path,
        title: 'Library',
        items: libraries.map((lib) => ({ path: `lib:${lib.uuid}`, label: lib.name, folder: true })),
      };
    }
    const { kind, parts } = parsePath(path);
    if (kind === 'lib' && parts.length === 1) {
      const [lib] = parts as [string];
      const libraries = this.#ids(await this.#get('/v1/libraries'));
      const detail = await this.#get(`/v1/library/${e(lib)}`);
      const items = this.#ids(
        typeof detail === 'object' && detail !== null ? (detail as { items?: unknown }).items : [],
      );
      const live = this.liveUuid();
      return {
        path,
        title: libraries.find((l) => l.uuid === lib)?.name ?? 'Library',
        parent: null,
        items: items.map((p) => ({
          path: `pres:${lib}:${p.uuid}`,
          label: p.name,
          folder: true,
          fire: true,
          ...(p.uuid === live ? { active: true } : {}),
        })),
      };
    }
    if (kind === 'pres' && parts.length === 2) {
      const [lib, uuid] = parts as [string, string];
      const presentation = await this.#presentation(uuid);
      const arrangement = resolveArrangement(presentation, presentation.libraryArrangement);
      return {
        path,
        title: presentation.id.name,
        parent: `lib:${lib}`,
        items: this.#slideItems(presentation, arrangement?.uuid, (i) => ({
          path: `slide:${lib}:${uuid}:${i}`,
          image: `presentation/${uuid}/${i}/${presentation.version}`,
        })),
      };
    }
    throw notFound('No such item');
  }

  #slideItems(
    presentation: Presentation,
    arrangementUuid: string | undefined,
    at: (index: number) => { path: string; image: string },
  ): BrowseItem[] {
    const slides = orderedSlides(presentation, resolveArrangement(presentation, arrangementUuid));
    return slides.map((slide, i) => ({
      ...at(i),
      label: slideLabel(slide, i),
      ...(slide.group.name ? { group: slide.group.name } : {}),
      ...(slide.group.color ? { color: slide.group.color } : {}),
      fire: slide.enabled,
    }));
  }

  async #browseTree(tree: Tree, path: string | null): Promise<BrowseResult> {
    const lists = TREE_LISTS[tree];
    const root = parsePlaylistTree(await this.#get(lists.list));
    const nodeItems = (nodes: PlaylistNode[]): BrowseItem[] =>
      nodes.map((node) => ({
        path: `${node.kind === 'group' ? 'folder' : 'pl'}:${node.id.uuid}`,
        label: node.id.name,
        folder: true,
        ...(tree === 'audio-library' && node.kind === 'playlist' ? { fire: true } : {}),
      }));
    /** Back from a playlist or folder goes to the folder holding it. */
    const parentOf = (above: PlaylistNode[]) => {
      const holder = above.at(-1);
      return holder ? `folder:${holder.id.uuid}` : null;
    };

    const search =
      tree === 'audio-library' ? { search: { placeholder: 'Search the audio bin' } } : {};
    if (path === null) return { path, title: lists.title, ...search, items: nodeItems(root) };
    const { kind, parts } = parsePath(path);

    if (kind === 'folder' && parts.length === 1) {
      const found = findPlaylist(root, parts[0]!);
      if (!found) throw notFound();
      return {
        path,
        title: found.node.id.name,
        parent: parentOf(found.above),
        ...search,
        items: nodeItems(found.node.children),
      };
    }

    if (kind === 'pl' && parts.length === 1) {
      const uuid = parts[0]!;
      const found = findPlaylist(root, uuid);
      if (!found) throw notFound();
      const base = { path, title: found.node.id.name, parent: parentOf(found.above) };
      if (tree === 'playlists') return { ...base, items: await this.#playlistItems(uuid) };
      const items = await this.#mediaItems(tree, uuid);
      if (tree === 'media-library') return { ...base, items };
      const minutes = Math.round(items.reduce((sum, i) => sum + (i.durationMs ?? 0), 0) / 60_000);
      return {
        ...base,
        ...search,
        kind: 'Audio playlist',
        detail: `${items.length} ${items.length === 1 ? 'file' : 'files'} · ${minutes} min`,
        ...(items.length > 0 ? { fire: true } : {}),
        items,
      };
    }

    if (kind === 'item' && parts.length === 3 && tree === 'playlists') {
      const [playlist, index, itemUuid] = parts as [string, string, string];
      if (!INDEX.test(index)) throw notFound('No such item');
      const item = await this.#checkItem(playlist, Number(index), itemUuid);
      if (!item.presentationUuid) throw notFound('That item has no slides');
      const presentation = await this.#presentation(item.presentationUuid);
      const version = contentVersion([presentation.version, item.arrangementUuid ?? null]);
      return {
        path,
        title: item.id.name,
        parent: `pl:${playlist}`,
        items: this.#slideItems(presentation, item.arrangementUuid, (i) => ({
          path: `cue:${playlist}:${index}:${itemUuid}:${i}`,
          image: `playlist/${playlist}/${index}/${i}/${version}`,
        })),
      };
    }
    throw notFound('No such item');
  }

  async #playlistItems(uuid: string): Promise<BrowseItem[]> {
    const playlist = parsePlaylist(await this.#get(`/v1/playlist/${e(uuid)}`));
    if (!playlist) throw notFound();
    const live = this.liveUuid();
    let group: { name: string; color?: string } | undefined;
    return playlist.items.map((item, index) => {
      if (item.type === 'header') {
        group = { name: item.id.name, ...(item.color ? { color: item.color } : {}) };
        return {
          path: `header:${uuid}:${index}`,
          label: item.id.name,
          header: true,
          ...(item.color ? { color: item.color } : {}),
        };
      }
      const hasSlides = item.type === 'presentation' && item.presentationUuid !== undefined;
      const detail = [
        item.arrangementName,
        item.durationMs ? formatDuration(item.durationMs) : undefined,
      ].filter(Boolean);
      return {
        path: `item:${uuid}:${index}:${item.id.uuid}`,
        label: item.id.name,
        ...(detail.length ? { detail: detail.join(' · ') } : {}),
        ...(group ? { group: group.name } : {}),
        ...(group?.color ? { color: group.color } : {}),
        ...(hasSlides ? { folder: true } : {}),
        fire: item.type !== 'placeholder',
        ...(item.presentationUuid && item.presentationUuid === live ? { active: true } : {}),
      };
    });
  }

  async #mediaItems(tree: 'media-library' | 'audio-library', uuid: string): Promise<BrowseItem[]> {
    const items = [];
    for (let start = 0; start < MAX_ITEMS; start += PAGE) {
      const page = parseMediaItems(
        await this.#get(`${TREE_LISTS[tree].one}/${e(uuid)}?start=${start}`),
      );
      items.push(...page);
      if (page.length < PAGE) break;
    }
    const playing = tree === 'audio-library' ? this.playingAudio() : undefined;
    return items.map((item) => {
      if (tree === 'audio-library') {
        return {
          path: `media:${uuid}:${item.id.uuid}`,
          label: item.id.name,
          ...(item.artist ? { detail: item.artist } : {}),
          ...(item.durationMs ? { durationMs: item.durationMs } : {}),
          fire: true,
          ...(playing !== undefined && item.id.name === playing ? { active: true } : {}),
        };
      }
      const media = MEDIA_KINDS.find((kind) => kind === item.type);
      return {
        path: `media:${uuid}:${item.id.uuid}`,
        label: item.id.name,
        ...(item.artist ? { detail: item.artist } : {}),
        ...(media ? { media } : {}),
        ...(item.durationMs ? { durationMs: item.durationMs } : {}),
        // Media items have thumbnails, by their own UUID.
        ...(SAFE.test(item.id.uuid) ? { image: `media/${item.id.uuid}` } : {}),
        fire: true,
      };
    });
  }

  /** Audio items whose name or artist has every word searched for, from every audio playlist. */
  async #searchAudio(path: string | null, query: string): Promise<BrowseResult> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const playlists: PlaylistNode[] = [];
    const walk = (nodes: PlaylistNode[]) => {
      for (const node of nodes) {
        if (node.kind === 'playlist') playlists.push(node);
        walk(node.children);
      }
    };
    walk(parsePlaylistTree(await this.#get(TREE_LISTS['audio-library'].list)));
    const items: BrowseItem[] = [];
    for (const playlist of playlists.slice(0, MAX_SEARCHED_PLAYLISTS)) {
      if (!SAFE.test(playlist.id.uuid)) continue;
      for (const item of await this.#mediaItems('audio-library', playlist.id.uuid)) {
        const text = `${item.label} ${item.detail ?? ''}`.toLowerCase();
        if (words.every((w) => text.includes(w))) items.push({ ...item, group: playlist.id.name });
      }
    }
    return {
      path,
      parent: path,
      title: `“${query}”`,
      kind: 'Search',
      detail: `${items.length} ${items.length === 1 ? 'file' : 'files'}`,
      query,
      search: { placeholder: 'Search the audio bin' },
      items,
    };
  }

  /** The playlist item at `index`, refusing if it is no longer the one the panel saw. */
  async #checkItem(playlist: string, index: number, itemUuid: string) {
    const detail = parsePlaylist(await this.#get(`/v1/playlist/${e(playlist)}`));
    const item = detail?.items[index];
    if (!item || item.id.uuid !== itemUuid) {
      throw notFound('The playlist changed since it was opened; open it again');
    }
    return item;
  }

  #ids(value: unknown): ItemId[] {
    return Array.isArray(value) ? value.flatMap((v) => parseItemId(v) ?? []) : [];
  }

  // --- firing -----------------------------------------------------------------------------

  command(command: LocalCommand): Promise<void> | undefined {
    if (command.capability !== 'browse') return undefined;
    if (!ENTITIES.some((entity) => entity.key === command.entity)) return undefined;
    return this.#fire(command.entity, command.params.path);
  }

  async #fire(entity: string, path: string): Promise<void> {
    const { kind, parts } = parsePath(path);
    const send = (url: string) => this.#ctx.api.send('GET', url);
    const index = (value: string) => {
      if (!INDEX.test(value)) throw notFound('No such item');
      return Number(value);
    };

    if (entity === 'library') {
      if (kind === 'pres' && parts.length === 2) {
        return send(`/v1/library/${e(parts[0]!)}/${e(parts[1]!)}/trigger`);
      }
      if (kind === 'slide' && parts.length === 3) {
        return send(`/v1/library/${e(parts[0]!)}/${e(parts[1]!)}/${index(parts[2]!)}/trigger`);
      }
    }
    if (entity === 'playlists') {
      if (kind === 'item' && parts.length === 3) {
        const at = index(parts[1]!);
        await this.#checkItem(parts[0]!, at, parts[2]!);
        return send(`/v1/playlist/${e(parts[0]!)}/${at}/trigger`);
      }
      if (kind === 'cue' && parts.length === 4) {
        const at = index(parts[1]!);
        await this.#checkItem(parts[0]!, at, parts[2]!);
        return send(`/v1/playlist/${e(parts[0]!)}/${at}/${index(parts[3]!)}/trigger`);
      }
    }
    // An audio playlist plays from its first item.
    if (entity === 'audio-library' && kind === 'pl' && parts.length === 1) {
      const [first] = await this.#mediaItems('audio-library', parts[0]!);
      if (!first) throw notFound('That playlist is empty');
      return this.#fire(entity, first.path);
    }
    if ((entity === 'media-library' || entity === 'audio-library') && kind === 'media') {
      if (parts.length === 2) {
        return send(`${TREE_LISTS[entity].one}/${e(parts[0]!)}/${e(parts[1]!)}/trigger`);
      }
    }
    throw new DriverError('invalid_params', 'That can’t be fired');
  }

  // --- thumbnails -------------------------------------------------------------------------

  /**
   * `presentation/<uuid>/<index>/<version>`, `playlist/<playlist>/<item>/<cue>/<version>` or
   * `media/<uuid>`. The version only keeps caches honest; ProPresenter doesn't need it.
   */
  fetchAsset(path: string): Promise<DriverAsset> {
    const parts = path.split('/');
    const ok = (values: string[], indexes: number[]) =>
      values.every((v) => SAFE.test(v)) && indexes.every((i) => INDEX.test(values[i]!));
    const quality = '?quality=400';
    if (parts[0] === 'presentation' && parts.length === 4 && ok(parts.slice(1), [1])) {
      return this.#ctx.api.image(`/v1/presentation/${parts[1]}/thumbnail/${parts[2]}${quality}`);
    }
    if (parts[0] === 'playlist' && parts.length === 5 && ok(parts.slice(1), [1, 2])) {
      return this.#ctx.api.image(
        `/v1/playlist/${parts[1]}/${parts[2]}/thumbnail/${parts[3]}${quality}`,
      );
    }
    if (parts[0] === 'media' && parts.length === 2 && ok(parts.slice(1), [])) {
      return this.#ctx.api.image(`/v1/media/${parts[1]}/thumbnail${quality}`);
    }
    // Icons: ProPresenter 22 answers SVG, though the document says PNG.
    if (parts[0] === 'macro' && parts.length === 3 && ok(parts.slice(1), [])) {
      return this.#ctx.api.image(`/v1/macro/${parts[1]}/icon?quality=96`);
    }
    if (parts[0] === 'clear-group' && parts.length === 3 && ok(parts.slice(1), [])) {
      return this.#ctx.api.image(`/v1/clear/group/${parts[1]}/icon?quality=96`);
    }
    return Promise.reject(notFound('No such picture'));
  }
}
