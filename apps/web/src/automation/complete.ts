/** What to suggest at a place in automation YAML: entities, actions, and trigger and condition types. */
import { CAPABILITIES } from '@enlighten/core';
import type { RefInfo } from './api.ts';

export interface Suggestion {
  label: string;
  detail?: string;
  /** What is written, if not the label. */
  apply?: string;
}

const TRIGGERS = [
  'state',
  'numeric_state',
  'time',
  'template',
  'startup',
  'device',
  'midi',
  'dmx',
  'rosstalk',
];
const CONDITIONS = ['state', 'numeric_state', 'time', 'template', 'and', 'or', 'not'];
const ACTIONS = Object.entries(CAPABILITIES).flatMap(([capability, { actions }]) =>
  Object.keys(actions).map((action) => `${capability}.${action}`),
);
const plain = (labels: string[]): Suggestion[] => labels.map((label) => ({ label }));

const indent = (line: string) => line.length - line.trimStart().length;

/** The key a list item belongs to, from the lines above it. */
function parentKey(above: string[], depth: number): string | undefined {
  for (let i = above.length - 1; i >= 0; i--) {
    const line = above[i]!;
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const isItem = line.trimStart().startsWith('- ');
    if (indent(line) > depth || (isItem && indent(line) === depth)) continue;
    return /^\s*(?:- )?(\w+):\s*(#.*)?$/.exec(line)?.[1];
  }
  return undefined;
}

/**
 * Suggestions for the text before the cursor (`before`, its line so far, with the lines
 * `above`), and how many characters they replace.
 */
export function suggest(
  before: string,
  above: string[],
  refs: readonly RefInfo[],
): { typed: number; options: Suggestion[] } | undefined {
  if (/^\s*#/.test(before)) return undefined;
  const typed = /[\w./-]*$/.exec(before)![0];
  const lead = before.slice(0, before.length - typed.length);
  const entities = (list = refs) => ({
    typed: typed.length,
    options: list.map((r) => ({
      label: r.ref,
      detail: `${r.name} · ${r.capabilities.join(', ')}`,
    })),
  });

  // Inside a template: state('…'), entity('…').
  if (/\{\{[^}]*\b(?:state|entity)\(\s*['"]$/.test(lead)) return entities();

  const key = /(?:^|[\s{,-])(\w+):\s+(?:\[\s*(?:[^\]]*,\s*)?)?['"]?$/.exec(lead)?.[1];
  const item = /^(\s*)- ['"]?$/.exec(lead);
  switch (key ?? (item ? parentKey(above, item[1]!.length) : undefined)) {
    case 'entity':
    case 'allow':
      return entities();
    case 'scene':
      return entities(refs.filter((r) => r.ref.startsWith('scene.')));
    case 'action':
      return { typed: typed.length, options: plain(ACTIONS) };
    case 'trigger':
      return { typed: typed.length, options: plain(TRIGGERS) };
    case 'condition':
      return { typed: typed.length, options: plain(CONDITIONS) };
    default:
      return undefined;
  }
}
