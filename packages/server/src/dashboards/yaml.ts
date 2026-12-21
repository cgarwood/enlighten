/**
 * Loads dashboard YAML into plain values, remembering the file and line of every object and
 * key so config problems can be reported where they were written.
 *
 * Supports `!include path/to/file.yaml` (relative to the including file, never outside the
 * dashboards folder), anchors and aliases, and `<<` merge keys.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  type Document,
  type Node,
} from 'yaml';
import type { SourceLocation, SourceMap } from '@enlighten/core/dashboard';

interface NodeSource {
  file: string;
  line: number;
  keys: Map<string | number, number>;
}

/** Where every loaded object came from. One per load of the dashboards folder. */
export class SourceRegistry implements SourceMap {
  readonly #sources = new WeakMap<object, NodeSource>();

  record(node: object, source: NodeSource): void {
    this.#sources.set(node, source);
  }

  locate(node: object, key?: string | number): SourceLocation | undefined {
    const source = this.#sources.get(node);
    if (!source) return undefined;
    const line = key === undefined ? undefined : source.keys.get(key);
    return { file: source.file, line: line ?? source.line };
  }

  link(copy: object, original: object): void {
    const source = this.#sources.get(original);
    if (source && !this.#sources.has(copy)) this.#sources.set(copy, source);
  }
}

export class YamlError extends Error {
  readonly file: string;
  readonly line: number | undefined;
  constructor(message: string, file: string, line?: number) {
    super(message);
    this.file = file;
    this.line = line;
  }
}

const INCLUDE_TAG = '!include';
const MAX_INCLUDE_DEPTH = 10;

export interface LoadResult {
  value: unknown;
  /** Every file read, relative to the root, including the file itself. */
  files: string[];
}

/** Reads a file relative to the dashboards folder; throws like `readFileSync`. */
export type ReadFile = (rel: string) => string;

const readFromDisk =
  (root: string): ReadFile =>
  (rel) =>
    readFileSync(path.join(root, rel), 'utf8');

/**
 * Load `file` (relative to `root`). Throws {@link YamlError}. `read` replaces reading from disk,
 * to check files before they are written.
 */
export function loadYaml(
  root: string,
  file: string,
  sources: SourceRegistry,
  read: ReadFile = readFromDisk(root),
): LoadResult {
  const files = new Set<string>();
  const value = loadFile(root, file, sources, files, [], read);
  return { value, files: [...files] };
}

function relative(root: string, absolute: string): string {
  return path.relative(root, absolute).split(path.sep).join('/');
}

function loadFile(
  root: string,
  file: string,
  sources: SourceRegistry,
  files: Set<string>,
  stack: string[],
  read: ReadFile,
): unknown {
  if (stack.includes(file)) {
    throw new YamlError(`!include loop: ${[...stack, file].join(' → ')}`, stack.at(-1) ?? file);
  }
  if (stack.length > MAX_INCLUDE_DEPTH) {
    throw new YamlError('!include nests too deeply', file);
  }
  files.add(file);
  let text: string;
  try {
    text = read(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new YamlError(
      code === 'ENOENT' ? 'File not found' : `Cannot read: ${String(error)}`,
      file,
    );
  }
  const lines = new LineCounter();
  const doc = parseDocument(text, {
    lineCounter: lines,
    prettyErrors: false,
    customTags: [{ tag: INCLUDE_TAG, resolve: (value: string) => value }],
  });
  const firstError = doc.errors[0];
  if (firstError) {
    const line = lines.linePos(firstError.pos[0]).line;
    throw new YamlError(firstError.message.split('\n')[0] ?? 'Invalid YAML', file, line);
  }

  const lineOf = (node: { range?: [number, number, number] | null } | null | undefined) =>
    node?.range ? lines.linePos(node.range[0]).line : 1;
  const converted = new Map<Node, unknown>();

  const convert = (node: unknown): unknown => {
    if (node === null || node === undefined) return null;
    if (isAlias(node)) {
      const target = node.resolve(doc as Document);
      return target ? convert(target) : null;
    }
    if (isScalar(node)) {
      if (node.tag === INCLUDE_TAG) {
        const target = String(node.value);
        const absolute = path.resolve(path.join(root, path.dirname(file)), target);
        const rel = relative(root, absolute);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          throw new YamlError(
            `!include ${target} is outside the dashboards folder`,
            file,
            lineOf(node),
          );
        }
        return loadFile(root, rel, sources, files, [...stack, file], read);
      }
      return node.value;
    }
    if (isSeq(node)) {
      if (converted.has(node)) return converted.get(node);
      const out: unknown[] = [];
      converted.set(node, out);
      const keys = new Map<number, number>();
      node.items.forEach((item, i) => {
        keys.set(i, lineOf(item as Node));
        out.push(convert(item));
      });
      sources.record(out, { file, line: lineOf(node), keys });
      return out;
    }
    if (isMap(node)) {
      if (converted.has(node)) return converted.get(node);
      const out: Record<string, unknown> = {};
      converted.set(node, out);
      const keys = new Map<string, number>();
      for (const pair of node.items) {
        const key = isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
        if (key === '<<') {
          // Merge keys: earlier explicit keys win, like YAML 1.1.
          const sourcesToMerge = isSeq(pair.value) ? pair.value.items : [pair.value];
          for (const source of sourcesToMerge) {
            const merged = convert(source);
            if (merged && typeof merged === 'object' && !Array.isArray(merged)) {
              for (const [k, v] of Object.entries(merged)) {
                if (!Object.hasOwn(out, k)) {
                  out[k] = v;
                  keys.set(k, lineOf(pair.key as Node));
                }
              }
            }
          }
          continue;
        }
        keys.set(key, lineOf(pair.key as Node));
        out[key] = convert(pair.value);
      }
      sources.record(out, { file, line: lineOf(node), keys });
      return out;
    }
    return null;
  };

  return convert(doc.contents);
}
