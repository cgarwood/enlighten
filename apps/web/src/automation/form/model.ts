/**
 * The automation forms' model: the file's value as the server reads it (comments already in
 * `notes:`), edited in place by path. What kind of step, trigger or condition each object is,
 * what a new one starts as, how it reads in a summary, and which problems belong to it.
 */
import {
  actionKind,
  AutomationConfig,
  retryProblems,
  ScriptConfig,
  type Action,
} from '@enlighten/core/automation';
import type { Issue } from '@enlighten/core/dashboard';

export type Path = (string | number)[];
export type Obj = Record<string, unknown>;
export type RoutineKind = 'automation' | 'script';

export const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const isInclude = (v: unknown): v is { $include: string } =>
  isObj(v) && typeof v.$include === 'string';
/** One item or a list, as a list. */
export const asList = (v: unknown): unknown[] =>
  v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];
export const pathKey = (path: Path) => path.join('.');

/** Drop keys left empty, so the file doesn't fill with `key: ''`. */
export function clean(o: Obj): Obj {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== null),
  );
}

/** `value` with `path` set to `next` (undefined removes a key). */
export function setIn(value: unknown, path: Path, next: unknown): unknown {
  if (path.length === 0) return next;
  const [head, ...rest] = path;
  if (typeof head === 'number') {
    const list = [...asList(value)];
    list[head] = setIn(list[head], rest, next);
    return list;
  }
  const obj: Obj = { ...(isObj(value) ? value : {}) };
  const inner = setIn(obj[head!], rest, next);
  if (inner === undefined) delete obj[head!];
  else obj[head!] = inner;
  return obj;
}

export function getIn(value: unknown, path: Path): unknown {
  let node = value;
  for (const part of path) {
    if (Array.isArray(node) || isObj(node)) node = (node as Record<string, unknown>)[part];
    else return undefined;
  }
  return node;
}

// ---------- List operations ----------

export function moved<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, item!);
  return next;
}

/** A copy of a step, without the `id` that must stay unique. */
export function duplicate(item: unknown): unknown {
  const copy = structuredClone(item) as unknown;
  if (isObj(copy)) {
    delete copy.id;
    if (typeof copy.alias === 'string') copy.alias = `${copy.alias} (copy)`;
  }
  return copy;
}

// ---------- Steps ----------

export const STEP_KINDS = [
  ['action', 'Send a command'],
  ['script', 'Run a script'],
  ['scene', 'Recall a scene'],
  ['delay', 'Wait a while'],
  ['wait_template', 'Wait until…'],
  ['wait_for_trigger', 'Wait for a trigger'],
  ['manual', 'Job for a person'],
  ['condition', 'Stop unless…'],
  ['if', 'If / then / else'],
  ['choose', 'Choose'],
  ['repeat', 'Repeat'],
  ['parallel', 'At the same time'],
  ['sequence', 'Group of steps'],
  ['stop', 'Stop'],
] as const;
export type StepKind = (typeof STEP_KINDS)[number][0] | 'unknown';
export const STEP_LABEL: Record<string, string> = Object.fromEntries(STEP_KINDS);
STEP_LABEL.unknown = 'Step';

const isScriptRun = (step: Obj) =>
  step.action === 'run.start' &&
  isObj(step.target) &&
  typeof step.target.entity === 'string' &&
  step.target.entity.startsWith('script.');

export function stepKind(step: unknown): StepKind {
  if (!isObj(step) || isInclude(step)) return 'unknown';
  const kind = actionKind(step);
  if (kind === 'action' && isScriptRun(step)) return 'script';
  return (kind as StepKind | undefined) ?? 'unknown';
}

export function newStep(kind: StepKind): Obj {
  switch (kind) {
    case 'action':
      return { action: '', target: { entity: '' } };
    case 'script':
      return { action: 'run.start', target: { entity: 'script.' } };
    case 'scene':
      return { scene: '' };
    case 'delay':
      return { delay: '1s' };
    case 'wait_template':
      return { wait_template: '{{  }}', timeout: '30s' };
    case 'wait_for_trigger':
      return { wait_for_trigger: [{ trigger: 'state', entity: '' }], timeout: '30s' };
    case 'manual':
      return { manual: '' };
    case 'condition':
      return { condition: 'template', value_template: '{{  }}' };
    case 'if':
      return { if: [{ condition: 'template', value_template: '{{  }}' }], then: [] };
    case 'choose':
      return { choose: [{ conditions: [], sequence: [] }] };
    case 'repeat':
      return { repeat: { count: 2, sequence: [] } };
    case 'parallel':
      return { parallel: [] };
    case 'sequence':
      return { sequence: [] };
    case 'stop':
      return { stop: '' };
    default:
      return {};
  }
}

const quote = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

/** One line about what a step does, for its collapsed card. */
export function stepSummary(step: unknown): string {
  if (isInclude(step)) return `included from ${step.$include}`;
  if (!isObj(step)) return '';
  const entity = isObj(step.target)
    ? [
        ...asList(step.target.entity),
        ...asList(step.target.room).map((room) => `room ${String(room)}`),
      ].join(', ')
    : '';
  switch (stepKind(step)) {
    case 'action':
      return [step.action, entity && `→ ${entity}`].filter(Boolean).join(' ');
    case 'script':
      return entity.replace(/^script\./, '');
    case 'scene':
      return quote(step.scene);
    case 'delay':
      return quote(step.delay);
    case 'wait_template':
      return `${quote(step.wait_template)}${step.timeout ? `, up to ${quote(step.timeout)}` : ''}`;
    case 'wait_for_trigger':
      return `${asList(step.wait_for_trigger).length} trigger(s)${step.timeout ? `, up to ${quote(step.timeout)}` : ''}`;
    case 'manual':
      return typeof step.alias === 'string' ? quote(step.manual) : String(step.help ?? '');
    case 'condition':
      return conditionSummary(step);
    case 'if':
      return `${asList(step.then).length} step(s)${step.else ? `, else ${asList(step.else).length}` : ''}`;
    case 'choose':
      return `${asList(step.choose).length} option(s)`;
    case 'repeat': {
      const r = isObj(step.repeat) ? step.repeat : {};
      return r.count !== undefined ? `${quote(r.count)} times` : r.while ? 'while…' : 'until…';
    }
    case 'parallel':
      return `${asList(step.parallel).length} at once`;
    case 'sequence':
      return `${asList(step.sequence).length} step(s)`;
    case 'stop':
      return quote(step.stop);
    default:
      return Object.keys(step).join(', ');
  }
}

/** The name a step goes by: its alias, else its id, else what it does. */
export function stepTitle(step: unknown): string {
  if (!isObj(step)) return '';
  return (
    (typeof step.alias === 'string' && step.alias) ||
    (typeof step.manual === 'string' && step.manual) ||
    (typeof step.id === 'string' && step.id) ||
    STEP_LABEL[stepKind(step)]!
  );
}

/**
 * Names `retry_from` can give for the wait at `index`: earlier steps of the same list, by alias
 * (or at the top level, id).
 */
export function retryTargets(list: unknown[], index: number, topLevel: boolean): string[] {
  const names: string[] = [];
  for (const step of list.slice(0, index)) {
    if (!isObj(step)) continue;
    if (topLevel && typeof step.id === 'string') names.push(step.id);
    if (typeof step.alias === 'string') names.push(step.alias);
  }
  return [...new Set(names)].reverse();
}

// ---------- Triggers ----------

export const TRIGGER_TYPES = [
  ['state', 'An entity changes'],
  ['numeric_state', 'A number crosses a line'],
  ['time', 'At a time of day'],
  ['template', 'An expression turns true'],
  ['startup', 'The server starts'],
  ['device', 'A device connects or drops'],
  ['midi', 'A MIDI message'],
  ['dmx', 'A DMX change'],
  ['rosstalk', 'A RossTalk command'],
] as const;
export const TRIGGER_LABEL: Record<string, string> = Object.fromEntries(TRIGGER_TYPES);

export function newTrigger(type: string): Obj {
  switch (type) {
    case 'numeric_state':
      return { trigger: type, entity: '', above: 0 };
    case 'time':
      return { trigger: type, at: '09:00' };
    case 'template':
      return { trigger: type, value_template: '{{  }}' };
    case 'startup':
      return { trigger: type };
    case 'device':
      return { trigger: type, device: '', to: 'disconnected' };
    default:
      return { trigger: type, entity: '' };
  }
}

export function triggerSummary(t: unknown): string {
  if (isInclude(t)) return `included from ${t.$include}`;
  if (!isObj(t)) return '';
  const entity = asList(t.entity).join(', ');
  switch (t.trigger) {
    case 'state':
      return [entity, t.to !== undefined && `→ ${asList(t.to).map(quote).join(' or ')}`]
        .filter(Boolean)
        .join(' ');
    case 'numeric_state':
      return [
        entity,
        t.above !== undefined && `above ${quote(t.above)}`,
        t.below !== undefined && `below ${quote(t.below)}`,
      ]
        .filter(Boolean)
        .join(' ');
    case 'time':
      return [asList(t.at).join(', '), t.weekday && asList(t.weekday).join(' ')]
        .filter(Boolean)
        .join(' · ');
    case 'template':
      return quote(t.value_template ?? '');
    case 'device':
      return `${quote(t.device ?? '')} ${quote(t.to ?? '')}`;
    case 'startup':
      return '';
    default:
      return entity;
  }
}

// ---------- Conditions ----------

export const CONDITION_TYPES = [
  ['state', 'An entity is…'],
  ['numeric_state', 'A number is above or below'],
  ['time', 'Time of day or weekday'],
  ['template', 'An expression is true'],
  ['and', 'All of these'],
  ['or', 'Any of these'],
  ['not', 'None of these'],
] as const;
export const CONDITION_LABEL: Record<string, string> = Object.fromEntries(CONDITION_TYPES);

export function newCondition(type: string): Obj {
  switch (type) {
    case 'state':
      return { condition: type, entity: '', state: '' };
    case 'numeric_state':
      return { condition: type, entity: '', above: 0 };
    case 'time':
      return { condition: type, after: '09:00' };
    case 'template':
      return { condition: type, value_template: '{{  }}' };
    default:
      return { condition: type, conditions: [] };
  }
}

export function conditionSummary(c: unknown): string {
  if (typeof c === 'string') return c;
  if (isInclude(c)) return `included from ${c.$include}`;
  if (!isObj(c)) return '';
  const entity = asList(c.entity).join(', ');
  switch (c.condition) {
    case 'state':
      return `${entity} is ${asList(c.state).map(quote).join(' or ')}`;
    case 'numeric_state':
      return [
        entity,
        c.above !== undefined && `above ${quote(c.above)}`,
        c.below !== undefined && `below ${quote(c.below)}`,
      ]
        .filter(Boolean)
        .join(' ');
    case 'time':
      return [
        c.after && `after ${quote(c.after)}`,
        c.before && `before ${quote(c.before)}`,
        c.weekday && asList(c.weekday).join(' '),
      ]
        .filter(Boolean)
        .join(', ');
    case 'template':
      return quote(c.value_template ?? '');
    default:
      return `${asList(c.conditions).length} condition(s)`;
  }
}

// ---------- Problems ----------

/** A problem with where it belongs in the file. */
export interface Problem {
  severity: 'error' | 'warning';
  message: string;
  /** Path in the file; undefined when it can't be placed. */
  path?: Path | undefined;
  /** For problems found in another file. */
  file?: string | undefined;
}

/** Keys whose value is a list of cards: steps, triggers, conditions, choices. */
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

/** Whether a path names a card (a routine, step, trigger, condition or choice), as the server does. */
export function isCardPath(path: Path, listFile: boolean): boolean {
  if (path.length === 0) return !listFile;
  if (path.includes('data') || path.includes('target')) return false;
  const last = path.at(-1);
  if (typeof last === 'number') {
    if (path.length === 1) return listFile;
    const parent = path.at(-2);
    return typeof parent === 'string' && LISTS.has(parent);
  }
  return false;
}

/** The card a problem at `path` shows on: the deepest card along it. */
export function cardOf(path: Path, listFile: boolean): Path {
  for (let n = path.length; n > 0; n--) {
    if (isCardPath(path.slice(0, n), listFile)) return path.slice(0, n);
  }
  return listFile ? path.slice(0, 1) : [];
}

/**
 * What the form can tell at once, by exact path: the schema's errors and retries with nothing to
 * resend. The server checks more (entities, capabilities, help topics); those come back by line.
 */
export function localProblems(kind: RoutineKind, value: unknown): Problem[] {
  if (JSON.stringify(value ?? null).includes('"$include"')) return [];
  const schema = kind === 'automation' ? AutomationConfig : ScriptConfig;
  const stepsKey = kind === 'automation' ? 'actions' : 'sequence';
  const problems: Problem[] = [];
  const items = Array.isArray(value) ? value : [value];
  items.forEach((item, i) => {
    const prefix: Path = Array.isArray(value) ? [i] : [];
    const result = schema.safeParse(item);
    if (!result.success) {
      for (const issue of result.error.issues) {
        problems.push({
          severity: 'error',
          message: issue.message,
          path: [...prefix, ...(issue.path as Path)],
        });
      }
      return;
    }
    const steps = (result.data as Record<string, unknown>)[stepsKey] as Action | Action[];
    for (const p of retryProblems(steps)) {
      problems.push({
        severity: 'error',
        message: p.message,
        path: [...prefix, stepsKey, ...p.path, p.key],
      });
    }
  });
  return problems;
}

/**
 * The server's problems placed by line, with the form's own: one list, each problem once. A
 * server problem the form found too (its message ends with the form's) is left out.
 */
export function placeProblems(
  file: string,
  server: Issue[],
  lines: (Path | null)[],
  local: Problem[],
): Problem[] {
  const out: Problem[] = [...local];
  for (const issue of server) {
    if (issue.file !== file) {
      out.push({ severity: issue.severity, message: issue.message, file: issue.file });
      continue;
    }
    const path = issue.line ? (lines[issue.line - 1] ?? undefined) : undefined;
    if (local.some((l) => issue.message.endsWith(l.message))) continue;
    out.push({ severity: issue.severity, message: issue.message, path });
  }
  return out;
}

export function routineKind(file: string): RoutineKind | undefined {
  if (file.startsWith('automations/')) return 'automation';
  if (file.startsWith('scripts/')) return 'script';
  return undefined;
}
