/**
 * Browsing: reading a device's tree of things to pick from (libraries, playlists, media bins)
 * one level at a time, on demand, instead of keeping it all in live state.
 *
 * An entity with the `browse` capability answers `browse` requests. Paths are opaque strings
 * the driver makes up; `null` asks for the top level. Firing an item is an ordinary command
 * (`browse.fire` with the item's path), so it goes through the same checks and log as any
 * other.
 */
import { z } from 'zod';
import { AssetPath, HexColor, type ValidationResult } from './capabilities.ts';

/**
 * What an option of an action takes, for an editor to offer the right control. `other` is anything
 * else, given as it is.
 */
export const BrowseOption = z.strictObject({
  type: z.enum(['text', 'number', 'checkbox', 'dropdown', 'multidropdown', 'other']),
  label: z.string().max(500),
  /** What the device uses when the option is left out. */
  default: z.unknown().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  choices: z
    .array(z.strictObject({ id: z.union([z.string(), z.number()]), label: z.string().max(500) }))
    .max(5_000)
    .optional(),
  /** Values besides the choices are fine too. */
  custom: z.boolean().optional(),
});
export type BrowseOption = z.infer<typeof BrowseOption>;

/** One entry of a browse level. */
export const BrowseItem = z.strictObject({
  /** What to pass to `browse` to open it, or to `browse.fire` to fire it. */
  path: z.string().min(1).max(1_000),
  label: z.string().max(500),
  /** A second line, e.g. a duration or an arrangement name. */
  detail: z.string().max(500).optional(),
  /** A section heading the item sits under, e.g. a slide group. */
  group: z.string().max(200).optional(),
  color: HexColor.optional(),
  image: AssetPath.optional(),
  /** Has children: tapping opens it. */
  folder: z.boolean().optional(),
  /** Can be fired. An item can be both, e.g. a presentation and its slides. */
  fire: z.boolean().optional(),
  /** A heading row, neither opened nor fired. */
  header: z.boolean().optional(),
  /** Neither opened nor fired: an option of the action this level is about. */
  option: BrowseOption.optional(),
  /** Live on the device right now, e.g. the track that is playing. */
  active: z.boolean().optional(),
  /** How long it plays, e.g. a track's length. */
  durationMs: z.number().nonnegative().optional(),
  /** What kind of media it is, when the device says: panels tag its tile Video, Still or Audio. */
  media: z.enum(['video', 'image', 'audio']).optional(),
});
export type BrowseItem = z.infer<typeof BrowseItem>;

export const BrowseResult = z.strictObject({
  /** The path that was read; `null` for the top level. */
  path: z.string().max(1_000).nullable(),
  title: z.string().max(500),
  /** Where "back" goes: a path, `null` for the top level, or absent at the top level. */
  parent: z.string().max(1_000).nullable().optional(),
  /** A small heading above the title saying what the level is, e.g. "Playlist". */
  kind: z.string().max(100).optional(),
  /** A line under the title, e.g. "14 songs · 52 min". */
  detail: z.string().max(500).optional(),
  image: AssetPath.optional(),
  /** The level itself can be fired with its own `path`, e.g. to play a whole playlist. */
  fire: z.boolean().optional(),
  /** The level can be searched: send a browse request with `query`. */
  search: z.strictObject({ placeholder: z.string().max(200).optional() }).optional(),
  /** The search this answers, if it was one. */
  query: z.string().max(200).optional(),
  items: z.array(BrowseItem).max(5_000),
});
export type BrowseResult = z.infer<typeof BrowseResult>;

/** A browse request as a driver receives it: addressed by entity key within the device. */
export interface LocalBrowseRequest {
  entity: string;
  path: string | null;
  /** Search words, for a level that offers `search`. */
  query?: string;
}

/** The longest search a panel may send. */
export const MAX_BROWSE_QUERY = 200;

/** Check a driver's browse answer before it reaches clients. */
export function validateBrowseResult(input: unknown): ValidationResult<BrowseResult> {
  const result = BrowseResult.safeParse(input);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, error: z.prettifyError(result.error) };
}

/** A picture or other file a driver serves for panels (see `AssetPath`). */
export interface DriverAsset {
  /** e.g. "image/jpeg". */
  contentType: string;
  data: Uint8Array;
}

/** The largest asset the server passes on. */
export const MAX_ASSET_BYTES = 8 * 1024 * 1024;

export function isAssetPath(path: string): boolean {
  return AssetPath.safeParse(path).success;
}

/** The URL a panel loads a device's asset from. */
export function assetUrl(deviceId: string, path: string): string {
  return `/api/devices/${encodeURIComponent(deviceId)}/assets/${path}`;
}
