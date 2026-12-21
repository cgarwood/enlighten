/**
 * Dashboard files as the visual editor holds them: plain values where every `!include` is kept
 * as a link, `{ $include: '../shared/power.yaml' }`, rather than replaced by what it pulls in.
 *
 * The editor edits these values, and the server writes them back out as YAML. To render or
 * check them, {@link expandIncludes} pulls the includes in, in memory, the way the server's
 * loader does from disk.
 */

/** A YAML value with its includes kept as links. */
export type RawValue = null | boolean | number | string | RawValue[] | { [key: string]: RawValue };

/** Where `!include` was written: the path as written, relative to the including file. */
export interface IncludeLink {
  $include: string;
}

export function isInclude(value: unknown): value is IncludeLink {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).$include === 'string' &&
    Object.keys(value).length === 1
  );
}

/** The folder of a file path (with a trailing slash), or '' at the top. */
function dirOf(file: string): string {
  const slash = file.lastIndexOf('/');
  return slash < 0 ? '' : file.slice(0, slash + 1);
}

/**
 * The path, relative to the dashboards folder, that `target` names when written in `from`.
 * Undefined when it leaves the folder.
 */
export function includeTarget(from: string, target: string): string | undefined {
  if (target.startsWith('/') || /^[a-zA-Z]:/.test(target)) return undefined;
  const parts: string[] = [];
  for (const part of (dirOf(from) + target).split(/[/\\]+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return undefined;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join('/');
}

/** How to write `to` as an `!include` in `from`: a path relative to `from`'s folder. */
export function includePath(from: string, to: string): string {
  const fromParts = dirOf(from).split('/').filter(Boolean);
  const toParts = to.split('/');
  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length - 1 &&
    fromParts[common] === toParts[common]
  ) {
    common++;
  }
  return [...fromParts.slice(common).map(() => '..'), ...toParts.slice(common)].join('/');
}

/** Where a value came from: its file, and the keys leading to it within that file. */
export interface FileLocation {
  file: string;
  path: (string | number)[];
  /** For a value from an included file: where the `!include` that pulled the file in is. */
  via?: FileLocation | undefined;
}

export interface ExpandIssue {
  message: string;
  file: string;
  path: (string | number)[];
}

export interface ExpandResult {
  value: unknown;
  /** Every file pulled in, the entry first. */
  files: string[];
  issues: ExpandIssue[];
}

const MAX_DEPTH = 10;

/**
 * `entry`'s value with every include pulled in. The value is a fresh copy; `onObject` is told
 * where each object and array in it came from, so an editor can map what it renders back to
 * the file to change.
 */
export function expandIncludes(
  files: Readonly<Record<string, RawValue | undefined>>,
  entry: string,
  onObject?: (copy: object, location: FileLocation) => void,
): ExpandResult {
  const used: string[] = [];
  const issues: ExpandIssue[] = [];

  const load = (file: string, stack: string[], via: FileLocation | undefined): unknown => {
    if (!used.includes(file)) used.push(file);
    const value = files[file];
    if (value === undefined) {
      issues.push({
        message: `File not found: ${file}`,
        file: via?.file ?? file,
        path: via?.path ?? [],
      });
      return null;
    }
    return copy(value, file, [], [...stack, file], via);
  };

  const copy = (
    value: RawValue,
    file: string,
    path: (string | number)[],
    stack: string[],
    via: FileLocation | undefined,
  ): unknown => {
    if (isInclude(value)) {
      const target = includeTarget(file, value.$include);
      if (target === undefined) {
        issues.push({
          message: `!include ${value.$include} is outside the dashboards folder`,
          file,
          path,
        });
        return null;
      }
      if (stack.includes(target)) {
        issues.push({ message: `!include loop: ${[...stack, target].join(' → ')}`, file, path });
        return null;
      }
      if (stack.length > MAX_DEPTH) {
        issues.push({ message: '!include nests too deeply', file, path });
        return null;
      }
      return load(target, stack, { file, path, via });
    }
    if (Array.isArray(value)) {
      const out = value.map((item, i) => copy(item, file, [...path, i], stack, via));
      onObject?.(out, { file, path, via });
      return out;
    }
    if (value !== null && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        out[key] = copy(item, file, [...path, key], stack, via);
      }
      onObject?.(out, { file, path, via });
      return out;
    }
    return value;
  };

  const value = load(entry, [], undefined);
  return { value, files: used, issues };
}

/** The files `value` (written in `file`) includes directly. */
export function includesOf(file: string, value: RawValue | undefined): string[] {
  const out = new Set<string>();
  const walk = (node: RawValue | undefined) => {
    if (isInclude(node)) {
      const target = includeTarget(file, node.$include);
      if (target) out.add(target);
    } else if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === 'object') {
      Object.values(node).forEach(walk);
    }
  };
  walk(value);
  return [...out];
}

/** Every file `entry` pulls in, directly or not, not counting itself. */
export function includedBy(
  files: Readonly<Record<string, RawValue | undefined>>,
  entry: string,
): string[] {
  const seen = new Set<string>();
  const visit = (file: string) => {
    for (const target of includesOf(file, files[file])) {
      if (seen.has(target) || target === entry) continue;
      seen.add(target);
      visit(target);
    }
  };
  visit(entry);
  return [...seen];
}

/** The value at `path` in `root`, or undefined. */
export function valueAt(root: unknown, path: readonly (string | number)[]): unknown {
  let node = root;
  for (const key of path) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string | number, unknown>)[key];
  }
  return node;
}

/**
 * A copy of `value`, written in `from`, to paste into `to`: its includes rewritten so they
 * still name the same files.
 */
export function moveIncludes(value: RawValue, from: string, to: string): RawValue {
  if (isInclude(value)) {
    const target = includeTarget(from, value.$include);
    return target === undefined ? value : { $include: includePath(to, target) };
  }
  if (Array.isArray(value)) return value.map((item) => moveIncludes(item, from, to));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, moveIncludes(item, from, to)]),
    );
  }
  return value;
}
