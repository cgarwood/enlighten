/**
 * Dashboard YAML as the visual editor reads and writes it.
 *
 * Reading keeps every `!include` as a link (`{ $include: path }`) and moves YAML comments into
 * `notes:` on the nearest dashboard, page, widget, standby or lock screen, since the editor
 * writes files from their values and comments would otherwise be lost. Anchors, aliases and
 * merge keys are expanded.
 *
 * Writing produces one fixed style that reads like a hand-written file: keys in a set order
 * (notes first, child widgets last), short lists and maps on one line, blank lines between
 * sections and pages.
 */
import { createHash } from 'node:crypto';
import {
  Document,
  isAlias,
  isMap,
  isScalar,
  isSeq,
  Pair,
  parseDocument,
  Scalar,
  YAMLMap,
  YAMLSeq,
  type Node,
  type ParsedNode,
} from 'yaml';
import { isInclude, type RawValue } from '@enlighten/core/dashboard';

const INCLUDE_TAG = '!include';
const includeTag = {
  tag: INCLUDE_TAG,
  resolve: (value: string) => value,
};

export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/** What reading a file for the editor changed or will lose when the editor saves it. */
export interface Migration {
  /** Comments moved into `notes:`. */
  notes: number;
  /** Comments with nowhere to go, which saving drops. */
  dropped: string[];
  /** The file uses anchors, aliases or merge keys, which saving expands. */
  expanded: boolean;
}

export interface RawFile {
  value: RawValue;
  migration: Migration;
}

export type Path = (string | number)[];

/** Objects that take `notes:` in a dashboard file, by where they sit. */
function takesNotes(path: Path): boolean {
  if (path.length === 0) return true;
  const last = path.at(-1);
  const parent = path.at(-2);
  if (typeof last === 'number') return parent === 'widgets' || parent === 'pages';
  if (path.length === 1) return last === 'standby' || last === 'lock' || last === 'widget';
  return false;
}

const commentText = (comment: string) =>
  comment
    .split('\n')
    .map((line) => line.replace(/^ ?/, ''))
    .join('\n')
    .trim();

/**
 * Parse YAML for the editor. Throws on a syntax error, with the line. `notesAt` says which
 * objects take `notes:` (by default, a dashboard file's).
 */
export function readRaw(text: string, notesAt: (path: Path) => boolean = takesNotes): RawFile {
  const doc = parseDocument(text, { customTags: [includeTag], prettyErrors: false });
  const first = doc.errors[0];
  if (first) {
    const line = text.slice(0, first.pos[0]).split('\n').length;
    throw new Error(`line ${line}: ${first.message.split('\n')[0]}`);
  }
  const migration: Migration = { notes: 0, dropped: [], expanded: false };

  /** Notes being collected for each object that takes them, with where they were written. */
  const pending = new Map<Record<string, RawValue>, { at: number; text: string }[]>();
  const add = (
    owner: Record<string, RawValue> | undefined,
    comment: string | null | undefined,
    at: Node | null | undefined,
    key?: string,
  ) => {
    if (!comment) return;
    const body = commentText(comment);
    if (!body) return;
    if (!owner) {
      migration.dropped.push(body);
      return;
    }
    const list = pending.get(owner) ?? [];
    list.push({ at: at?.range?.[0] ?? 0, text: key ? `${key} — ${body}` : body });
    pending.set(owner, list);
    migration.notes++;
  };
  const notesOwner = (path: Path, value: RawValue) =>
    notesAt(path) &&
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !isInclude(value)
      ? value
      : undefined;

  const convert = (
    node: unknown,
    path: Path,
    owner: Record<string, RawValue> | undefined,
  ): RawValue => {
    if (node === null || node === undefined) return null;
    const n = node as ParsedNode;
    if ('anchor' in n && n.anchor) migration.expanded = true;
    if (isAlias(node)) {
      migration.expanded = true;
      const target = node.resolve(doc);
      return target ? convert(target, path, owner) : null;
    }
    if (isScalar(node)) {
      if (node.tag === INCLUDE_TAG) return { $include: String(node.value) };
      const value = node.value;
      if (value instanceof Date) return value.toISOString();
      if (typeof value === 'bigint') return Number(value);
      return (value ?? null) as RawValue;
    }
    if (isSeq(node)) {
      const out: RawValue[] = [];
      node.items.forEach((item, i) => {
        const itemPath = [...path, i];
        const value = convert(item, itemPath, owner);
        const itemOwner = notesOwner(itemPath, value) ?? owner;
        const itemNode = item as Node | null;
        // A comment above the first item is attached to the list; it is about the item.
        if (i === 0) add(itemOwner, node.commentBefore, itemNode);
        add(itemOwner, itemNode?.commentBefore, itemNode);
        add(itemOwner, itemNode?.comment, itemNode);
        out.push(value);
      });
      if (node.items.length === 0) add(owner, node.commentBefore, node);
      add(owner, node.comment, node);
      return out;
    }
    if (isMap(node)) {
      const out: Record<string, RawValue> = {};
      const self = notesAt(path) ? out : owner;
      for (const [index, pair] of node.items.entries()) {
        const keyNode = pair.key as Node | null;
        const key = isScalar(keyNode) ? String(keyNode.value) : String(keyNode);
        if (key === '<<') {
          migration.expanded = true;
          const sources = isSeq(pair.value) ? pair.value.items : [pair.value];
          for (const source of sources) {
            const merged = convert(source, path, self);
            if (merged && typeof merged === 'object' && !Array.isArray(merged)) {
              for (const [k, v] of Object.entries(merged)) if (!Object.hasOwn(out, k)) out[k] = v;
            }
          }
          continue;
        }
        const valuePath = [...path, key];
        const value = convert(pair.value, valuePath, self);
        out[key] = value;
        // A comment on a key whose value takes notes belongs to that value.
        const valueOwner = notesOwner(valuePath, value);
        const valueNode = pair.value as Node | null;
        // A comment above the first key of a file is about the whole file, not that key.
        const aboutFile = path.length === 0 && index === 0;
        if (valueOwner) add(valueOwner, keyNode?.commentBefore, keyNode);
        else add(self, keyNode?.commentBefore, keyNode, aboutFile ? undefined : key);
        if (isScalar(valueNode) || isAlias(valueNode)) {
          add(self, valueNode?.commentBefore, valueNode, key);
          add(self, valueNode?.comment, valueNode, key);
        } else if (valueNode && isMap(valueNode)) {
          add(valueOwner ?? self, valueNode.commentBefore, valueNode, valueOwner ? undefined : key);
        }
      }
      add(self, node.comment, node);
      return out;
    }
    return null;
  };

  const value = convert(doc.contents, [], undefined);
  // In a file that is a list of items, what is said at the top is about the first.
  const root =
    notesOwner([], value) ?? (Array.isArray(value) ? notesOwner([0], value[0]!) : undefined);
  const contents = doc.contents as Node | null;
  add(root, doc.commentBefore, null);
  if (contents && !isSeq(contents)) add(root, contents.commentBefore, null);
  add(root, doc.comment, contents ? ({ range: [text.length, 0, 0] } as never) : null);

  for (const [owner, notes] of pending) {
    const existing =
      typeof owner.notes === 'string' && owner.notes.trim() ? [owner.notes.trim()] : [];
    notes.sort((a, b) => a.at - b.at);
    owner.notes = [...existing, ...notes.map((n) => n.text)].join('\n');
  }
  return { value, migration };
}

// ---------- Writing ----------

/** Keys written first and last, by the kind of object; other keys keep their order between. */
const ORDER: Record<string, { first: string[]; last: string[] }> = {
  dashboard: {
    first: [
      'notes',
      'editor',
      'title',
      'icon',
      'room',
      'theme',
      'home',
      'tokens',
      'breakpoints',
      'shell',
      'access',
      'help',
      'entities',
      'defaults',
    ],
    last: ['standby', 'lock', 'pages'],
  },
  page: {
    first: [
      'notes',
      'editor',
      'id',
      'title',
      'icon',
      'color',
      'nav',
      'help',
      'columns',
      'rows',
      'gap',
      'visibility',
    ],
    last: ['tokens', 'defaults', 'widgets'],
  },
  widget: {
    first: [
      'notes',
      'editor',
      'use',
      'with',
      'type',
      'id',
      'entity',
      'bind',
      'title',
      'subtitle',
      'icon',
      'color',
      'background',
    ],
    last: [
      'visibility',
      'disabled',
      'lock',
      'confirm',
      'tap',
      'style',
      'class',
      'tokens',
      'at',
      'size',
      'defaults',
      'widgets',
    ],
  },
  theme: {
    first: ['notes', 'editor', 'title', 'extends', 'color_scheme', 'tokens', 'css', 'fonts'],
    last: ['defaults'],
  },
  template: { first: ['notes', 'editor', 'description', 'params'], last: ['widget'] },
  screen: { first: ['notes'], last: ['defaults', 'widgets'] },
  action: { first: ['action', 'entity', 'call', 'page', 'topic'], last: ['params'] },
  other: { first: ['notes'], last: [] },
};

export type FileKind = 'dashboard' | 'theme' | 'template' | 'page' | 'widget' | 'other';

/** Guess what a file holds from its path and contents. */
export function fileKind(file: string, value: RawValue): FileKind {
  if (file.startsWith('themes/')) return 'theme';
  if (file.startsWith('templates/')) return 'template';
  if (/(^|\/)dashboard\.ya?ml$/.test(file)) return 'dashboard';
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if ('pages' in value) return 'dashboard';
    if ('type' in value || 'use' in value) return 'widget';
    if ('id' in value && 'widgets' in value) return 'page';
  }
  return 'other';
}

function dashboardKindAt(path: Path, root: FileKind, value: Record<string, RawValue>): string {
  if (path.length === 0) return root;
  const last = path.at(-1);
  const parent = path.at(-2);
  if (typeof last === 'number' && parent === 'widgets') return 'widget';
  if (typeof last === 'number' && parent === 'pages') return 'page';
  if (root === 'template' && path.length === 1 && last === 'widget') return 'widget';
  if (root === 'dashboard' && path.length === 1 && (last === 'standby' || last === 'lock'))
    return 'screen';
  if (typeof value.action === 'string') return 'action';
  return 'other';
}

/** How a kind of file is written. */
export interface YamlStyle {
  /** The kind of object at a path, for {@link YamlStyle.order}. */
  kindAt(path: Path, value: Record<string, RawValue>): string;
  /** Keys written first and last, by kind; `other` for the rest. */
  order: Record<string, { first: string[]; last: string[] }>;
  /** A blank line before this key of a map, or item of a list. */
  blankBefore(path: Path, at: string | number, value: RawValue): boolean;
  /** Never on one line, though short. */
  block?(path: Path, value: RawValue): boolean;
}

function dashboardStyle(root: FileKind): YamlStyle {
  return {
    kindAt: (path, value) => dashboardKindAt(path, root, value),
    order: ORDER,
    blankBefore: (path, at, value) =>
      // Between pages, and before each top-level section of a dashboard.
      typeof at === 'number'
        ? path.at(-1) === 'pages'
        : path.length === 0 &&
          root === 'dashboard' &&
          at !== 'notes' &&
          !!value &&
          typeof value === 'object' &&
          !isInclude(value),
  };
}

function orderKeys(value: Record<string, RawValue>, kind: string, style: YamlStyle): string[] {
  const { first, last } = style.order[kind] ?? style.order.other ?? { first: [], last: [] };
  const keys = Object.keys(value);
  return [
    ...first.filter((k) => keys.includes(k)),
    ...keys.filter((k) => !first.includes(k) && !last.includes(k)),
    ...last.filter((k) => keys.includes(k)),
  ];
}

/** About how long a value is written on one line, in flow style. */
function flowLength(value: RawValue): number {
  if (value === null) return 4;
  if (isInclude(value)) return 10 + value.$include.length;
  if (Array.isArray(value)) return value.reduce<number>((sum, v) => sum + flowLength(v) + 2, 2);
  if (typeof value === 'object') {
    return Object.entries(value).reduce<number>(
      (sum, [k, v]) => sum + k.length + 2 + flowLength(v) + 2,
      4,
    );
  }
  return (
    String(value).length + (typeof value === 'string' && /[:#{}[\],&*!|>'"%@`]/.test(value) ? 2 : 0)
  );
}

const FLOW_WIDTH = 80;

/** Short lists and plain maps go on one line; anything with notes, widgets or pages never does. */
function canFlow(value: RawValue, depth = 0): boolean {
  if (depth > 2) return false;
  if (typeof value === 'string') return !value.includes('\n');
  if (value === null || typeof value !== 'object' || isInclude(value)) return !isInclude(value);
  const items = Array.isArray(value) ? value : Object.values(value);
  if (
    !Array.isArray(value) &&
    ['notes', 'widgets', 'pages', 'type', 'use'].some((k) => k in value)
  ) {
    return false;
  }
  return items.every((item) => canFlow(item, depth + 1));
}

function toNode(doc: Document, value: RawValue, path: Path, style: YamlStyle): Node {
  if (isInclude(value)) {
    const node = new Scalar(value.$include);
    node.tag = INCLUDE_TAG;
    return node;
  }
  if (Array.isArray(value)) {
    const seq = new YAMLSeq();
    value.forEach((item, i) => {
      const node = toNode(doc, item, [...path, i], style);
      if (i > 0 && style.blankBefore(path, i, item)) node.spaceBefore = true;
      seq.items.push(node);
    });
    if (
      path.length > 0 &&
      value.length > 0 &&
      !style.block?.(path, value) &&
      canFlow(value) &&
      flowLength(value) <= FLOW_WIDTH
    ) {
      seq.flow = true;
    }
    return seq;
  }
  if (value !== null && typeof value === 'object') {
    const map = new YAMLMap();
    const kind = style.kindAt(path, value);
    for (const [i, key] of orderKeys(value, kind, style).entries()) {
      const keyNode = new Scalar(key);
      const valueNode = toNode(doc, value[key]!, [...path, key], style);
      if (i > 0 && style.blankBefore(path, key, value[key]!)) keyNode.spaceBefore = true;
      map.items.push(new Pair(keyNode, valueNode));
    }
    if (
      path.length > 0 &&
      !style.block?.(path, value) &&
      Object.keys(value).length > 0 &&
      canFlow(value) &&
      flowLength(value) <= FLOW_WIDTH
    ) {
      map.flow = true;
    }
    return map;
  }
  const scalar = new Scalar(value);
  if (typeof value === 'string') {
    if (value.includes('\n')) scalar.type = Scalar.BLOCK_LITERAL;
    else if (needsQuotes(value)) {
      scalar.type = value.includes("'") ? Scalar.QUOTE_DOUBLE : Scalar.QUOTE_SINGLE;
    }
  }
  return scalar;
}

/**
 * Text that older YAML readers (and people who know Home Assistant) would take for something
 * else unquoted, `on`, `09:55`, or that holds a template, is written in quotes.
 */
function needsQuotes(value: string): boolean {
  return (
    /^(y|n|yes|no|on|off|true|false|null|~)$/i.test(value) ||
    /^[-+]?[\d_]+(:[0-5]?\d)+(\.\d*)?$/.test(value) ||
    value.includes('{{')
  );
}

/** Write a value as YAML in the editor's style. */
export function writeRaw(file: string, value: RawValue): string {
  return writeYaml(value, dashboardStyle(fileKind(file, value)));
}

/** Write a value as YAML in a style. */
export function writeYaml(value: RawValue, style: YamlStyle): string {
  const doc = new Document(null, { customTags: [includeTag] });
  doc.contents = toNode(doc, value, [], style) as never;
  return doc.toString({ lineWidth: 0, flowCollectionPadding: true, singleQuote: true });
}
