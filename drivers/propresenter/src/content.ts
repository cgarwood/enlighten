/**
 * ProPresenter content: presentations and their arrangements, playlists, media and audio
 * playlists, messages, props, stage screens and capture. Pure parsing and helpers, kept apart
 * from the network so they can be tested.
 *
 * **Arrangements.** A presentation's slides come in groups (Verse 1, Chorus); an arrangement
 * is an order of groups, and may repeat one. Which arrangement applies, and which index
 * space each endpoint counts in, was measured on ProPresenter 22.0.1 (Windows) with a
 * presentation whose library-default arrangement (Test, 74 cues), playlist arrangement
 * (Standard, 59) and Master (51) all differed:
 *
 * - The arrangement in effect is the governing playlist item's `arrangement_uuid` when the
 *   presentation was triggered from a playlist, otherwise the presentation's library default
 *   (`current_arrangement`), otherwise Master. Bitfocus Companion's ProPresenter module
 *   (1.2.0-rc6) settled on the same rule.
 * - `presentation/slide_index` `index` and "next"/"previous" follow the arrangement in effect.
 *   Its `total_cues` is right only on the first update after a playlist trigger; later
 *   updates give the library default's count, so the driver counts the slides itself.
 * - `presentation/{uuid}/{index}/trigger`, `presentation/active/{index}/trigger` and
 *   `presentation/{uuid}/thumbnail/{index}` count in the library-default arrangement, and the
 *   triggers leave the playlist: "next" then follows the library default too.
 * - `playlist/{id}/{item}/{cue}/trigger` and `playlist/{id}/{item}/thumbnail/{cue}` count in
 *   the playlist item's arrangement, and keep the playlist in effect.
 *
 * So the driver lists the slides in the order of the arrangement in effect (repeats
 * included, as ProPresenter steps through them) and goes to one with the matching endpoint.
 * Changing a presentation's arrangement while it is live sends no update; the driver catches
 * up the next time the presentation or playlist changes.
 */
import { createHash } from 'node:crypto';
import { parseItemId, type ItemId } from './protocol.ts';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** ProPresenter colours are 0–1 components; `undefined` for none or fully transparent. */
export function colorToHex(value: unknown): string | undefined {
  if (!isObject(value)) return undefined;
  const { red, green, blue, alpha } = value;
  if (typeof red !== 'number' || typeof green !== 'number' || typeof blue !== 'number') {
    return undefined;
  }
  if (typeof alpha === 'number' && alpha <= 0) return undefined;
  const hex = (c: number) =>
    Math.round(Math.max(0, Math.min(1, c)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${hex(red)}${hex(green)}${hex(blue)}`;
}

/** Slide text uses \r, \n and \r\n for line breaks (seen on ProPresenter 22). */
export const normalizeText = (text: string) => text.replace(/\r\n?/g, '\n');

/** A short hash for versioning asset paths: a changed presentation gets new thumbnail paths. */
export function contentVersion(value: unknown): string {
  return createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 10);
}

// --- macros and clear groups ------------------------------------------------------------------

/** A macro or clear group: its id, the colour set in ProPresenter, and its icon as an asset. */
export interface StyledItem {
  id: ItemId;
  color?: string;
  /** `macro/<uuid>/<version>` or `clear-group/<uuid>/<version>`. */
  image?: string;
}

/**
 * Read `GET /v1/macros` (`color`, `image_type`) or `GET /v1/clear/groups` (`tint`, `icon`).
 * The icon's version is a hash of its type, so picking another icon in ProPresenter gives a
 * new path. A custom icon replaced by another custom one keeps its path until caches expire.
 */
export function parseStyledList(value: unknown, kind: 'macro' | 'clear-group'): StyledItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isObject(item)) return [];
    const id = parseItemId(item.id);
    if (!id) return [];
    const color = colorToHex(kind === 'macro' ? item.color : item.tint);
    const icon = kind === 'macro' ? item.image_type : item.icon;
    const safe = /^[A-Za-z0-9_-]{1,100}$/.test(id.uuid);
    return [
      {
        id,
        ...(color ? { color } : {}),
        ...(safe ? { image: `${kind}/${id.uuid}/${contentVersion(icon ?? null)}` } : {}),
      },
    ];
  });
}

// --- presentations ----------------------------------------------------------------------------

export interface Slide {
  text: string;
  label: string;
  enabled: boolean;
}

export interface SlideGroup {
  uuid: string;
  name: string;
  color?: string;
  slides: Slide[];
}

export interface Arrangement {
  uuid: string;
  name: string;
  /** Group UUIDs in order; a group may appear more than once. */
  groups: string[];
}

export interface Presentation {
  id: ItemId;
  /** Groups in document (Master) order. */
  groups: SlideGroup[];
  arrangements: Arrangement[];
  /** The arrangement selected in the library, used when no playlist item governs. */
  libraryArrangement?: string;
  /** Changes whenever the slides or arrangements do; used to version thumbnail paths. */
  version: string;
}

/** `GET /v1/presentation/{uuid}` or `/v1/presentation/active`: the `presentation` object. */
export function parsePresentation(value: unknown): Presentation | undefined {
  const presentation = isObject(value) && isObject(value.presentation) ? value.presentation : value;
  if (!isObject(presentation)) return undefined;
  const id = parseItemId(presentation.id);
  if (!id) return undefined;
  const groups: SlideGroup[] = (Array.isArray(presentation.groups) ? presentation.groups : [])
    .filter(isObject)
    .map((group, n) => {
      const color = colorToHex(group.color);
      return {
        // Groups without a UUID can't be named by an arrangement; give them a local one.
        uuid: str(group.uuid) || `group-${n}`,
        name: str(group.name),
        ...(color ? { color } : {}),
        slides: (Array.isArray(group.slides) ? group.slides : []).filter(isObject).map((s) => ({
          text: normalizeText(str(s.text)),
          label: str(s.label),
          enabled: s.enabled !== false,
        })),
      };
    });
  const arrangements: Arrangement[] = (
    Array.isArray(presentation.arrangements) ? presentation.arrangements : []
  )
    .filter(isObject)
    .flatMap((a) => {
      const arrangementId = parseItemId(a.id);
      if (!arrangementId) return [];
      const order = Array.isArray(a.groups) ? a.groups.filter((g) => typeof g === 'string') : [];
      return [{ uuid: arrangementId.uuid, name: arrangementId.name, groups: order }];
    });
  const library = str(presentation.current_arrangement);
  return {
    id,
    groups,
    arrangements,
    ...(library ? { libraryArrangement: library } : {}),
    version: contentVersion([groups, arrangements, library]),
  };
}

/**
 * The arrangement a UUID names, or `undefined` for Master. Falls back to Master for an unknown
 * UUID, and for an arrangement with no groups, which Pro 21.3.1 on Windows reports for Master
 * (per the Companion module).
 */
export function resolveArrangement(
  presentation: Presentation,
  uuid: string | undefined,
): Arrangement | undefined {
  if (!uuid) return undefined;
  const arrangement = presentation.arrangements.find((a) => a.uuid === uuid);
  return arrangement && arrangement.groups.length > 0 ? arrangement : undefined;
}

export interface OrderedSlide extends Slide {
  group: SlideGroup;
}

/** The slides in the order an arrangement plays them; Master (document order) without one. */
export function orderedSlides(
  presentation: Presentation,
  arrangement: Arrangement | undefined,
): OrderedSlide[] {
  const byUuid = new Map(presentation.groups.map((g) => [g.uuid, g]));
  const groups = arrangement
    ? arrangement.groups.flatMap((uuid) => byUuid.get(uuid) ?? [])
    : presentation.groups;
  return groups.flatMap((group) => group.slides.map((slide) => ({ ...slide, group })));
}

/** A slide's name on a panel: its label, else its first line, else "Slide n". */
export function slideLabel(slide: Slide, index: number): string {
  const line = slide.text.split('\n').find((l) => l.trim() !== '');
  return slide.label.trim() || line?.trim() || `Slide ${index + 1}`;
}

// --- playlists --------------------------------------------------------------------------------

export interface PlaylistNode {
  id: ItemId;
  /** `group` holds other playlists; `playlist` holds items. */
  kind: 'playlist' | 'group';
  children: PlaylistNode[];
}

/**
 * `GET /v1/playlists`, `/v1/media/playlists` or `/v1/audio/playlists`: a tree of playlists
 * and folders. Presentation playlists say `field_type`, media and audio ones `type`.
 */
export function parsePlaylistTree(value: unknown): PlaylistNode[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).flatMap((node) => {
    const id = parseItemId(node.id);
    if (!id) return [];
    const kind = (node.field_type ?? node.type) === 'group' ? 'group' : 'playlist';
    return [{ id, kind, children: parsePlaylistTree(node.children) }];
  });
}

/** Find a playlist or folder anywhere in a tree, with the folders above it. */
export function findPlaylist(
  tree: PlaylistNode[],
  uuid: string,
  above: PlaylistNode[] = [],
): { node: PlaylistNode; above: PlaylistNode[] } | undefined {
  for (const node of tree) {
    if (node.id.uuid === uuid) return { node, above };
    const found = findPlaylist(node.children, uuid, [...above, node]);
    if (found) return found;
  }
  return undefined;
}

export type PlaylistItemType =
  'presentation' | 'placeholder' | 'header' | 'media' | 'audio' | 'livevideo';

export interface PlaylistItem {
  id: ItemId;
  type: PlaylistItemType | string;
  hidden: boolean;
  color?: string;
  presentationUuid?: string;
  /** The arrangement the playlist item selects; absent means Master. */
  arrangementUuid?: string;
  arrangementName?: string;
  durationMs?: number;
}

function parsePlaylistItem(value: unknown): PlaylistItem | undefined {
  if (!isObject(value)) return undefined;
  const id = parseItemId(value.id);
  if (!id) return undefined;
  const info = isObject(value.presentation_info) ? value.presentation_info : undefined;
  const color = colorToHex(value.header_color);
  const presentationUuid = str(info?.presentation_uuid);
  const arrangementUuid = str(info?.arrangement_uuid);
  const arrangementName = str(info?.arrangement_name);
  return {
    id,
    type: str(value.type),
    hidden: value.is_hidden === true,
    ...(color ? { color } : {}),
    ...(presentationUuid ? { presentationUuid } : {}),
    ...(arrangementUuid ? { arrangementUuid } : {}),
    ...(arrangementName ? { arrangementName } : {}),
    ...(typeof value.duration === 'number' && value.duration > 0
      ? { durationMs: value.duration * 1000 }
      : {}),
  };
}

export interface Playlist {
  id: ItemId;
  items: PlaylistItem[];
}

/**
 * `GET /v1/playlist/{id}` (an object), or `/v1/media/playlist/{id}` and
 * `/v1/audio/playlist/{id}`, which the document shows as a one-element array.
 */
export function parsePlaylist(value: unknown): Playlist | undefined {
  const playlist = Array.isArray(value) ? value[0] : value;
  if (!isObject(playlist)) return undefined;
  const id = parseItemId(playlist.id);
  if (!id) return undefined;
  const items = (Array.isArray(playlist.items) ? playlist.items : []).flatMap(
    (item) => parsePlaylistItem(item) ?? [],
  );
  return { id, items };
}

export interface ActiveEntry {
  playlist?: ItemId;
  item?: ItemId;
  /** The full playlist item, with its arrangement; missing on some versions and PCO items. */
  playlistItem?: PlaylistItem;
}

export interface ActivePlaylists {
  presentation: ActiveEntry;
  announcements: ActiveEntry;
}

function parseActiveEntry(value: unknown): ActiveEntry {
  if (!isObject(value)) return {};
  const playlist = parseItemId(value.playlist);
  const item = parseItemId(value.item);
  const playlistItem = parsePlaylistItem(value.playlist_item);
  return {
    ...(playlist ? { playlist } : {}),
    ...(item ? { item } : {}),
    ...(playlistItem ? { playlistItem } : {}),
  };
}

/** `GET /v1/playlist/active`: the playlist and item last triggered on each layer. */
export function parseActivePlaylists(value: unknown): ActivePlaylists {
  return {
    presentation: parseActiveEntry(isObject(value) ? value.presentation : undefined),
    announcements: parseActiveEntry(isObject(value) ? value.announcements : undefined),
  };
}

/** `GET /v1/playlist/focused`, `/v1/media/playlist/active` and similar: a playlist and item. */
export function parsePlaylistPointer(value: unknown): ActiveEntry {
  return parseActiveEntry(value);
}

/**
 * The arrangement in effect for the live presentation on one layer: the governing playlist
 * item's, else the library default's (see the top of this file).
 */
export function arrangementInEffect(
  presentation: Presentation,
  active: ActiveEntry,
): Arrangement | undefined {
  const item = active.playlistItem;
  if (item && item.presentationUuid === presentation.id.uuid) {
    // The playlist item's choice wins, including Master (no arrangement_uuid).
    return resolveArrangement(presentation, item.arrangementUuid);
  }
  return resolveArrangement(presentation, presentation.libraryArrangement);
}

// --- media and audio --------------------------------------------------------------------------

export interface MediaItem {
  id: ItemId;
  type: string;
  artist?: string;
  durationMs?: number;
}

/** Items of `GET /v1/media/playlist/{id}` or `/v1/audio/playlist/{id}`. */
export function parseMediaItems(value: unknown): MediaItem[] {
  const playlist = Array.isArray(value) ? value[0] : value;
  const items = isObject(playlist) && Array.isArray(playlist.items) ? playlist.items : [];
  return items.filter(isObject).flatMap((item) => {
    const id = parseItemId(item.id);
    if (!id) return [];
    const artist = str(item.artist);
    return [
      {
        id,
        type: str(item.type),
        ...(artist ? { artist } : {}),
        ...(typeof item.duration === 'number' && item.duration > 0
          ? { durationMs: item.duration * 1000 }
          : {}),
      },
    ];
  });
}

/** `1:05` or `1:02:03`, for durations in browse lists. */
export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

// --- messages -----------------------------------------------------------------------------------

export interface MessageToken {
  name: string;
  /** Text tokens are filled in by panels; timer and clock tokens are sent back unchanged. */
  kind: 'text' | 'other';
  text: string;
  raw: Record<string, unknown>;
}

export interface Message {
  id: ItemId;
  text: string;
  tokens: MessageToken[];
  active: boolean;
}

/** `GET /v1/messages`. */
export function parseMessages(value: unknown): Message[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).flatMap((message) => {
    const id = parseItemId(message.id);
    if (!id) return [];
    const tokens = (Array.isArray(message.tokens) ? message.tokens : [])
      .filter(isObject)
      .flatMap((token): MessageToken[] => {
        const name = str(token.name);
        if (!name) return [];
        const text = isObject(token.text) ? token.text : undefined;
        return [
          {
            name,
            kind: text ? 'text' : 'other',
            text: str(text?.text),
            raw: token,
          },
        ];
      });
    return [{ id, text: str(message.message), tokens, active: message.is_active === true }];
  });
}

/**
 * The body of `POST /v1/message/{id}/trigger`: every token, text tokens with the values
 * given (or their current ones), other tokens as ProPresenter reported them.
 */
export function messageTriggerBody(message: Message, values: Record<string, string>): unknown[] {
  return message.tokens.map((token) =>
    token.kind === 'text'
      ? { name: token.name, text: { text: values[token.name] ?? token.text } }
      : token.raw,
  );
}

// --- props, stage, capture ----------------------------------------------------------------------

export interface Prop {
  id: ItemId;
  active: boolean;
}

/** `GET /v1/props`. */
export function parseProps(value: unknown): Prop[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).flatMap((prop) => {
    const id = parseItemId(prop.id);
    return id ? [{ id, active: prop.is_active === true }] : [];
  });
}

/** `GET /v1/stage/screens` (plain identifiers) and `/v1/stage/layouts` (`{ id }` objects). */
export function parseIdentifiers(value: unknown): ItemId[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const id = parseItemId(isObject(entry) && isObject(entry.id) ? entry.id : entry);
    return id ? [id] : [];
  });
}

/** `GET /v1/stage/layout_map`: the layout UUID on each stage screen, by screen UUID. */
export function parseLayoutMap(value: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (!Array.isArray(value)) return map;
  for (const entry of value) {
    if (!isObject(entry)) continue;
    const screen = parseItemId(entry.screen);
    const layout = parseItemId(entry.layout);
    if (screen && layout) map.set(screen.uuid, layout.uuid);
  }
  return map;
}

export interface CaptureStatus {
  state: 'active' | 'inactive' | 'caution' | 'error';
  time: string;
  description: string;
}

/**
 * `GET /v1/capture/status`. The document calls the description `status_description`;
 * ProPresenter 22 sends `status_text`. Both are read.
 */
export function parseCaptureStatus(value: unknown): CaptureStatus | undefined {
  if (!isObject(value)) return undefined;
  const state = value.status;
  if (state !== 'active' && state !== 'inactive' && state !== 'caution' && state !== 'error') {
    return undefined;
  }
  return {
    state,
    time: str(value.capture_time),
    description: str(value.status_description) || str(value.status_text),
  };
}

/** `GET /v1/announcement/slide_index`. */
export function parseAnnouncementIndex(
  value: unknown,
): { index: number; presentation: ItemId } | undefined {
  if (!isObject(value) || !isObject(value.announcement_index)) return undefined;
  const { index, presentation_id: id } = value.announcement_index;
  const presentation = parseItemId(id);
  return typeof index === 'number' && presentation ? { index, presentation } : undefined;
}

/** `GET /v1/presentation/slide_index`, keeping the presentation's UUID. */
export function parsePresentationIndex(
  value: unknown,
): { index: number; presentation: ItemId } | undefined {
  if (!isObject(value) || !isObject(value.presentation_index)) return undefined;
  const { index, presentation_id: id } = value.presentation_index;
  const presentation = parseItemId(id);
  return typeof index === 'number' && presentation ? { index, presentation } : undefined;
}
