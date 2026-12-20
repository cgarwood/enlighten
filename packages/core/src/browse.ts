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
  /** Live on the device right now. */
  active: z.boolean().optional(),
});
export type BrowseItem = z.infer<typeof BrowseItem>;

export const BrowseResult = z.strictObject({
  /** The path that was read; `null` for the top level. */
  path: z.string().max(1_000).nullable(),
  title: z.string().max(500),
  /** Where "back" goes: a path, `null` for the top level, or absent at the top level. */
  parent: z.string().max(1_000).nullable().optional(),
  items: z.array(BrowseItem).max(5_000),
});
export type BrowseResult = z.infer<typeof BrowseResult>;

/** A browse request as a driver receives it: addressed by entity key within the device. */
export interface LocalBrowseRequest {
  entity: string;
  path: string | null;
}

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
