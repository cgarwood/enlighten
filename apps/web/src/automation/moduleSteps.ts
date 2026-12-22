/**
 * Companion modules in automation YAML: where in a `module.run` step the cursor is, what to suggest
 * there, and where a step made with the picker goes.
 */
import type { ModuleAction, ModuleOption } from '../lib/moduleActions.ts';
import type { RefInfo } from './api.ts';
import type { Suggestion } from './complete.ts';

const indent = (line: string) => line.length - line.trimStart().length;
const blank = (line: string) => line.trim() === '' || line.trimStart().startsWith('#');

/** The lines of the list item at `depth` that line `at` is in: from its dash to the next item. */
function itemAround(lines: string[], at: number): { from: number; to: number } | undefined {
  let depth = blank(lines[at]!) ? Infinity : indent(lines[at]!);
  for (let from = at; from >= 0; from--) {
    const line = lines[from]!;
    if (blank(line) || indent(line) > depth) continue;
    if (/^\s*- /.test(line) && (from === at || indent(line) < depth)) {
      let to = from + 1;
      while (to < lines.length && (blank(lines[to]!) || indent(lines[to]!) > indent(line))) to++;
      while (blank(lines[to - 1]!)) to--;
      return { from, to: Math.max(to, at + 1) };
    }
    depth = Math.min(depth, indent(line));
  }
  return undefined;
}

export interface ModulePlace {
  entityId: string;
  action?: string;
  /** What is being typed: the module's action, an option's name, or the value of one. */
  at: 'action' | 'option' | { value: string };
  /** Characters before the cursor that a suggestion replaces. */
  typed: number;
  /** Inside quotes already. */
  quoted: boolean;
}

/** Where the cursor is, if that is a place in a `module.run` step that the module knows about. */
export function modulePlace(
  lines: string[],
  at: number,
  column: number,
  refs: readonly RefInfo[],
): ModulePlace | undefined {
  // The innermost item may be a list within the step's data; steps can't be in there.
  const item = itemAround(lines, at);
  if (!item) return undefined;
  const step = lines.slice(item.from, item.to);
  const keys = indent(step[0]!) + 2;
  const own = step.map((line, i) => (i === 0 ? line.replace('- ', '  ') : line));
  const isRun = (line: string) =>
    indent(line) === keys && /^\s*action:\s*['"]?module\.run\b/.test(line);
  if (!own.some(isRun)) return undefined;

  const ref = own.map((line) => /\bentity:\s*\[?\s*['"]?([\w./-]+)/.exec(line)?.[1]).find(Boolean);
  const target = refs.find((r) => r.ref === ref && r.capabilities.includes('module'));
  if (!target) return undefined;
  const action = own
    .filter((line) => !isRun(line))
    .map((line) => /(?:^|[\s{,])action:\s*(?:"([^"]+)"|'([^']+)'|([^\s'",}#]+))/.exec(line))
    .map((m) => m?.[1] ?? m?.[2] ?? m?.[3])
    .find(Boolean);

  const here = at - item.from;
  if (isRun(own[here]!)) return undefined;
  const before = own[here]!.slice(0, column);
  const typed = /[\w./-]*$/.exec(before)![0].length;
  const lead = before.slice(0, before.length - typed);
  const place = {
    entityId: target.id,
    ...(action ? { action } : {}),
    typed,
    quoted: /['"]$/.test(lead),
  };

  // Whether the cursor is among the options: on the same line in braces, or below `options:`.
  const flow = /(?:^|[\s{,])options:\s*\{([^}]*)$/.exec(lead);
  let inOptions = flow !== null;
  if (!inOptions) {
    const depth = indent(own[here]!) || column;
    const parent = own.slice(0, here).findLast((line) => !blank(line) && indent(line) < depth);
    inOptions = parent !== undefined && /^\s*options:\s*(#.*)?$/.test(parent);
  }
  const key = /(?:^|[\s{,])['"]?([\w.-]+)['"]?:\s+\[?(?:[^\]{}]*,\s*)?['"]?$/.exec(lead)?.[1];
  const startsKey = flow ? /(?:^|,)\s*$/.test(flow[1]!) : /^\s*$/.test(lead);
  if (inOptions && startsKey) return { ...place, at: 'option' };
  if (inOptions && key) return { ...place, at: { value: key } };
  return key === 'action' ? { ...place, at: 'action' } : undefined;
}

/** Text as YAML would read it back: quoted when it must be. */
const written = (value: string | number, quoted: boolean) =>
  quoted || typeof value === 'number' || /^(?!(?:true|false|null|~)$)[A-Za-z_][\w./-]*$/.test(value)
    ? String(value)
    : JSON.stringify(value);

const option = (label: string, detail: string, apply = label): Suggestion => ({
  label,
  detail,
  ...(apply === label ? {} : { apply }),
});

/** Suggestions for a place, given what the module has. */
export function suggestActions(place: ModulePlace, actions: ModuleAction[]): Suggestion[] {
  return actions.map(({ id, name }) => option(id, name, written(id, place.quoted)));
}
export function suggestOptions(place: ModulePlace, options: ModuleOption[]): Suggestion[] {
  if (place.at === 'option') return options.map((o) => option(o.id, o.label, `${o.id}: `));
  const { value: id } = place.at as { value: string };
  const found = options.find((o) => o.id === id);
  if (found?.type === 'checkbox') return [{ label: 'true' }, { label: 'false' }];
  return (found?.choices ?? []).map((c) =>
    option(String(c.id), c.label, written(c.id, place.quoted)),
  );
}

// ---------- Adding a step ----------

const STEP_LISTS =
  /^(\s*)(?:- )?(?:actions|sequence|then|else|default):\s*(?:\[\s*\])?\s*(?:#.*)?$/;

/**
 * Put a step in the list of steps the cursor is in, after the one it is in; without one, at the end
 * of the file's own steps. Returns what to insert before which line, or undefined if there is no
 * list of steps. `replace` is a line that had an empty list (`[]`) written out.
 */
export function placeStep(
  lines: string[],
  at: number,
  step: string,
): { line: number; text: string; replace?: string } | undefined {
  const listOf = (item: number): boolean => {
    const depth = indent(lines[item]!);
    for (let i = item - 1; i >= 0; i--) {
      const line = lines[i]!;
      if (blank(line)) continue;
      const isItem = /^\s*- /.test(line);
      if (indent(line) > depth || (indent(line) === depth && isItem)) continue;
      return STEP_LISTS.test(line);
    }
    return false;
  };
  const shifted = (depth: number) =>
    step
      .trimEnd()
      .split('\n')
      .map((line) => ' '.repeat(depth) + line)
      .join('\n') + '\n';
  const firstOf = (list: number) => {
    const line = lines[list]!;
    const depth = STEP_LISTS.exec(line)![1]!.length + (/^\s*- /.test(line) ? 2 : 0);
    const next = lines.findIndex((l, i) => i > list && !blank(l));
    const item = next >= 0 && /^\s*- /.test(lines[next]!) && indent(lines[next]!) >= depth;
    return {
      line: list + 1,
      text: shifted(item ? indent(lines[next]!) : depth + 2),
      ...(line.includes('[') ? { replace: line.replace(/\s*\[\s*\]/, '') } : {}),
    };
  };

  if (STEP_LISTS.test(lines[at]!)) return firstOf(at);
  // From the item the cursor is in outwards, the first that is a step.
  let item = itemAround(lines, at);
  while (item && !listOf(item.from)) {
    const depth = indent(lines[item.from]!);
    let outer = item.from - 1;
    while (outer >= 0 && (blank(lines[outer]!) || indent(lines[outer]!) >= depth)) outer--;
    item = outer >= 0 ? itemAround(lines, outer) : undefined;
  }
  if (item) return { line: item.to, text: shifted(indent(lines[item.from]!)) };

  const list = lines.findIndex((line) => /^(?:actions|sequence):/.test(line));
  if (list < 0 || !STEP_LISTS.test(lines[list]!)) return undefined;
  let end = list + 1;
  while (end < lines.length && (blank(lines[end]!) || /^(?:\s|- )/.test(lines[end]!))) end++;
  while (blank(lines[end - 1]!)) end--;
  if (end === list + 1) return firstOf(list);
  const first = lines.slice(list + 1).find((line) => !blank(line))!;
  return { line: end, text: shifted(indent(first)) };
}

/** A `module.run` step as YAML. JSON is YAML too, and needs no care with quoting. */
export function moduleStep(
  ref: string,
  params: { action?: string; options?: Record<string, unknown> },
): string {
  const flow = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(flow).join(', ')}]`;
    if (typeof value === 'object' && value !== null) {
      const entries = Object.entries(value).map(([k, v]) => `${written(k, false)}: ${flow(v)}`);
      return entries.length ? `{ ${entries.join(', ')} }` : '{}';
    }
    return typeof value === 'string' ? written(value, false) : JSON.stringify(value);
  };
  const lines = [
    '- action: module.run',
    `  target: { entity: ${ref} }`,
    '  data:',
    `    action: ${written(params.action ?? '', false)}`,
  ];
  if (params.options) lines.push(`    options: ${flow(params.options)}`);
  return lines.join('\n') + '\n';
}
