/** Which Home Assistant entities a device exposes, from its include, exclude and label settings. */

export interface FilterConfig {
  include: string;
  exclude: string;
  /** Label ids that also include an entity. Empty when no label is configured. */
  labelIds: string[];
}

export type EntityFilter = (entityId: string, labels: readonly string[]) => boolean;

/** Split a list of entity patterns separated by commas, spaces or new lines. */
export function parsePatterns(list: string): string[] {
  return list
    .split(/[\s,]+/)
    .map((pattern) => pattern.trim().toLowerCase())
    .filter((pattern) => pattern !== '');
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`);
}

export function compileFilter(config: FilterConfig): EntityFilter {
  const include = parsePatterns(config.include).map(globToRegExp);
  const exclude = parsePatterns(config.exclude).map(globToRegExp);
  const labelIds = new Set(config.labelIds);
  const everything = include.length === 0 && labelIds.size === 0;

  return (entityId, labels) => {
    if (exclude.some((re) => re.test(entityId))) return false;
    if (everything) return true;
    return include.some((re) => re.test(entityId)) || labels.some((id) => labelIds.has(id));
  };
}
