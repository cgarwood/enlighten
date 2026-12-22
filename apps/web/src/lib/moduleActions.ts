/**
 * What a hosted Companion module can do, read from the running module when an editor asks. Kept for
 * a few seconds, because suggestions ask on every key.
 */
import type { BrowseOption, BrowseResult } from '@enlighten/core';
import { browse } from './live.ts';

export interface ModuleAction {
  id: string;
  name: string;
}
export interface ModuleOption extends BrowseOption {
  id: string;
}

const KEEP_MS = 10_000;
const recent = new Map<string, { at: number; level: Promise<BrowseResult> }>();

function read(entityId: string, path: string): Promise<BrowseResult> {
  const key = `${entityId}#${path}`;
  const known = recent.get(key);
  if (known && Date.now() - known.at < KEEP_MS) return known.level;
  const level = browse(entityId, path);
  recent.set(key, { at: Date.now(), level });
  // Ask again next time.
  level.catch(() => recent.delete(key));
  return level;
}

export async function moduleActions(entityId: string): Promise<ModuleAction[]> {
  const { items } = await read(entityId, 'actions');
  return items.map(({ label, detail }) => ({ id: label, name: detail ?? label }));
}

export async function moduleOptions(entityId: string, action: string): Promise<ModuleOption[]> {
  const { items } = await read(entityId, `actions/${action}`);
  return items.flatMap(({ label, option }) => (option ? [{ ...option, id: label }] : []));
}
