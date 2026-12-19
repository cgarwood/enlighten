/**
 * Entity references in dashboard config. Admins rarely write full entity ids; a reference is
 * one of:
 *
 * - an **alias** from `entities.yaml` or the dashboard's `entities:` (`vip1`), so swapping a
 *   device means re-pointing one alias, not editing every panel;
 * - **`device/key`**, where `device` is the device's id or the slug of its label
 *   (`dlive-sim/ip-1` for a device labelled "dLive (sim)");
 * - a **full id**, `site/room/device/key`.
 *
 * The server builds a {@link RefTable} for each dashboard and sends it with the dashboard, so
 * panels resolve references the same way when they evaluate expressions.
 */
import { isEntityId, isValidSegment, type EntityId } from '../ids.ts';

export interface RefTable {
  site: string;
  room: string;
  /** Alias → the reference it stands for (any of the three forms). */
  aliases: Record<string, string>;
  /** Device id or label slug → device id. */
  devices: Record<string, string>;
}

export type RefResult = { ok: true; id: EntityId } | { ok: false; error: string };

export const ALIAS_PATTERN = /^[a-z0-9][a-z0-9_-]*$/i;

export function resolveRef(ref: string, table: RefTable, seen: string[] = []): RefResult {
  if (isEntityId(ref)) return { ok: true, id: ref };
  const parts = ref.split('/');
  if (parts.length === 1) {
    const target = table.aliases[ref];
    if (target === undefined) return { ok: false, error: `No entity alias "${ref}"` };
    if (seen.includes(ref)) {
      return { ok: false, error: `Alias loop: ${[...seen, ref].join(' → ')}` };
    }
    return resolveRef(target, table, [...seen, ref]);
  }
  if (parts.length === 2) {
    const [device, key] = parts as [string, string];
    const deviceId = table.devices[device];
    if (deviceId === undefined) return { ok: false, error: `No device "${device}" in "${ref}"` };
    if (!isValidSegment(key)) return { ok: false, error: `"${key}" is not a valid entity key` };
    return { ok: true, id: `${table.site}/${table.room}/${deviceId}/${key}` };
  }
  return { ok: false, error: `"${ref}" is not an entity reference` };
}

/** A resolver that remembers its answers; the table does not change while a dashboard is shown. */
export function refResolver(table: RefTable): (ref: string) => EntityId | undefined {
  const cache = new Map<string, EntityId | undefined>();
  return (ref) => {
    if (!cache.has(ref)) {
      const result = resolveRef(ref, table);
      cache.set(ref, result.ok ? result.id : undefined);
    }
    return cache.get(ref);
  };
}
