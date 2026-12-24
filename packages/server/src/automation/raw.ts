/**
 * Automation and script YAML as the browser editor's forms read and write it.
 *
 * The same rules as the dashboard editor ({@link readRaw}): `!include` stays a link, comments
 * move into `notes:` on the nearest routine, trigger, condition, step or choice, and writing
 * produces one fixed style, Home Assistant's order of keys (what it does first, nested steps
 * last), short values on one line.
 */
import { isMap, isScalar, isSeq, LineCounter, parseDocument, type Node } from 'yaml';
import { actionKind } from '@enlighten/core/automation';
import type { RawValue } from '@enlighten/core/dashboard';
import {
  readRaw,
  writeYaml,
  type Migration,
  type Path,
  type YamlStyle,
} from '../dashboards/raw.ts';

/** Keys whose value is a list of steps, triggers, conditions or choices. */
const LISTS = new Set([
  'triggers',
  'wait_for_trigger',
  'conditions',
  'actions',
  'sequence',
  'then',
  'else',
  'default',
  'parallel',
  'choose',
  'if',
  'while',
  'until',
]);

/** Whether the object at a path is one the editor shows as a card, so it takes `notes:`. */
function isCard(path: Path): boolean {
  if (path.length === 0) return true;
  if (path.includes('data') || path.includes('target')) return false;
  const last = path.at(-1);
  if (typeof last === 'number') {
    // An item of a file that is a list of routines.
    if (path.length === 1) return true;
    const parent = path.at(-2);
    return typeof parent === 'string' && LISTS.has(parent);
  }
  // One item written without a list: `then: { action: … }`.
  return typeof last === 'string' && LISTS.has(last);
}

const ORDER: YamlStyle['order'] = {
  routine: {
    first: ['notes', 'editor', 'id', 'alias', 'description', 'room', 'icon', 'mode', 'max'],
    last: ['initial_state', 'triggers', 'conditions', 'actions', 'sequence'],
  },
  trigger: {
    first: [
      'notes',
      'trigger',
      'entity',
      'value',
      'device',
      'from',
      'to',
      'not_from',
      'not_to',
      'above',
      'below',
      'at',
      'weekday',
      'value_template',
      'for',
    ],
    last: ['enabled'],
  },
  condition: {
    first: [
      'notes',
      'alias',
      'condition',
      'entity',
      'value',
      'state',
      'match',
      'above',
      'below',
      'after',
      'before',
      'weekday',
      'value_template',
    ],
    last: ['enabled', 'conditions'],
  },
  option: { first: ['notes', 'alias'], last: ['conditions', 'sequence'] },
  step: {
    first: [
      'notes',
      'id',
      'alias',
      'action',
      'target',
      'data',
      'scene',
      'delay',
      'stop',
      'error',
      'manual',
      'help',
      'until',
      'optional',
      'wait_template',
      'wait_for_trigger',
      'timeout',
      'on_timeout',
      'retries',
      'retry_from',
      'continue_on_timeout',
    ],
    last: [
      'enabled',
      'after',
      'continue_on_error',
      'if',
      'then',
      'else',
      'choose',
      'default',
      'repeat',
      'parallel',
      'sequence',
    ],
  },
  repeat: { first: ['count', 'while', 'until'], last: ['sequence'] },
  other: { first: [], last: [] },
};

function kindAt(path: Path, value: Record<string, RawValue>, listFile: boolean): string {
  if (path.length === 0 || (listFile && path.length === 1)) return 'routine';
  if (path.at(-1) === 'repeat') return 'repeat';
  if (!isCard(path)) return 'other';
  if (typeof path.at(-1) === 'number' && path.at(-2) === 'choose') return 'option';
  if ('trigger' in value) return 'trigger';
  const kind = actionKind(value);
  if (kind === 'condition' || (kind === undefined && 'condition' in value)) return 'condition';
  return 'step';
}

function automationStyle(value: RawValue): YamlStyle {
  const listFile = Array.isArray(value);
  return {
    kindAt: (path, v) => kindAt(path, v, listFile),
    order: ORDER,
    // A blank line between the routines of a file that holds several.
    blankBefore: (path, at) => listFile && path.length === 0 && typeof at === 'number',
    // Steps, triggers and conditions, and lists of them, each get lines of their own.
    block: (path, v) =>
      Array.isArray(v) ? LISTS.has(String(path.at(-1))) : isCard(path) || path.at(-1) === 'repeat',
  };
}

/** Which line of a file is about what: for each line, the path to the deepest value on it. */
export function linePaths(text: string): (Path | null)[] {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, customTags: [includeTag] });
  const out: (Path | null)[] = text.split('\n').map(() => null);
  const mark = (node: Node | null | undefined, path: Path) => {
    if (!node?.range) return;
    const line = lines.linePos(node.range[0]).line - 1;
    if (line >= 0 && line < out.length) out[line] = path;
  };
  const visit = (node: unknown, path: Path) => {
    if (isSeq(node)) {
      node.items.forEach((item, i) => {
        mark(item as Node, [...path, i]);
        visit(item, [...path, i]);
      });
    } else if (isMap(node)) {
      for (const pair of node.items) {
        const key = isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
        mark(pair.key as Node, [...path, key]);
        visit(pair.value, [...path, key]);
      }
    }
  };
  visit(doc.contents, []);
  return out;
}
const includeTag = { tag: '!include', resolve: (value: string) => value };

/** Read a file for the forms. Throws on a syntax error, with the line. */
export function readAutomation(text: string): {
  value: RawValue;
  migration: Migration;
  /** False when it says `editor: false` (at the top, or on any item of a list). */
  editable: boolean;
} {
  const { value, migration } = readRaw(text, isCard);
  const items = Array.isArray(value) ? value : [value];
  const editable = !items.some(
    (item) => item && typeof item === 'object' && !Array.isArray(item) && item.editor === false,
  );
  return { value, migration, editable };
}

/** Write a value from the forms as YAML in the editor's style. */
export function writeAutomation(value: RawValue): string {
  return writeYaml(value, automationStyle(value));
}
