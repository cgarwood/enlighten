import { describe, expect, it } from 'vitest';
import {
  modulePlace,
  moduleStep,
  placeStep,
  suggestActions,
  suggestOptions,
} from './moduleSteps.ts';

const refs = [
  { ref: 'hub/module', id: 's/r/hub/module', name: 'Hub', capabilities: ['module', 'browse'] },
  { ref: 'vip1', id: 's/r/mixer/vip1', name: 'VIP 1', capabilities: ['level'] },
];
/** `|` marks the cursor. */
function place(text: string) {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.includes('|'));
  const column = lines[at]!.indexOf('|');
  lines[at] = lines[at]!.replace('|', '');
  return modulePlace(lines, at, column, refs);
}
const step = (rest: string) =>
  `alias: x
actions:
  - delay: 1s
  - action: module.run
    target: { entity: hub/module }
${rest}
  - action: level.set
    target: { entity: vip1 }
`;

describe('modulePlace', () => {
  it('knows what is being typed in a module.run step', () => {
    const action = { entityId: 's/r/hub/module', at: 'action', typed: 2, quoted: false };
    expect(place(step('    data:\n      action: ro|'))).toMatchObject(action);
    expect(place(step('    data: { action: ro|'))).toMatchObject(action);

    const named = { action: 'route', typed: 1 };
    const option = { ...named, at: 'option' };
    const data = '    data:\n      action: route\n';
    expect(place(step(`${data}      options:\n        s|`))).toMatchObject(option);
    expect(place(step(`${data}      options:\n        out: 1\n        s|`))).toMatchObject(option);
    expect(place(step(`${data}      options: { out: 1, s|`))).toMatchObject(option);
    expect(place(step(`${data}      options: { s|`))).toMatchObject(option);

    const value = { ...named, at: { value: 'source' } };
    expect(place(step(`${data}      options:\n        source: 2|`))).toMatchObject(value);
    expect(place(step(`${data}      options: { out: 1, source: 2|`))).toMatchObject(value);
    expect(place(step(`${data}      options: { source: "2|`))).toMatchObject({
      ...value,
      quoted: true,
    });
  });

  it('works whatever the order of the step’s keys', () => {
    const text = `sequence:
  - alias: Go
    data:
      action: route
      options:
        source: |
    target:
      entity: hub/module
    action: module.run`;
    expect(place(text)).toMatchObject({ action: 'route', at: { value: 'source' } });
  });

  it('leaves everything else to the usual suggestions', () => {
    expect(place('actions:\n  - action: mod|')).toBeUndefined();
    expect(place(step('').replace('module.run', 'module.run|'))).toBeUndefined();
    expect(place(step('').replace('hub/module', 'hub|'))).toBeUndefined();
    expect(place(step('').replace('level.set', 'le|'))).toBeUndefined();
    expect(place(step('    data:\n      act|'))).toBeUndefined();
    expect(place('alias: |')).toBeUndefined();
  });
});

describe('suggestions', () => {
  const at = { entityId: 'x', typed: 0, quoted: false };
  const options = [
    {
      id: 'source',
      type: 'dropdown' as const,
      label: 'Source',
      choices: [
        { id: 1, label: 'Camera' },
        { id: '1', label: 'As text' },
        { id: 'two words', label: 'Two' },
      ],
    },
    { id: 'cut', type: 'checkbox' as const, label: 'Cut' },
  ];

  it('are written so that YAML reads them back', () => {
    expect(suggestActions({ ...at, at: 'action' }, [{ id: 'route', name: 'Route' }])).toEqual([
      { label: 'route', detail: 'Route' },
    ]);
    expect(suggestOptions({ ...at, at: 'option' }, options)[0]).toEqual({
      label: 'source',
      detail: 'Source',
      apply: 'source: ',
    });
    const values = (quoted: boolean) =>
      suggestOptions({ ...at, quoted, at: { value: 'source' } }, options).map(
        (o) => o.apply ?? o.label,
      );
    expect(values(false)).toEqual(['1', '"1"', '"two words"']);
    expect(values(true)).toEqual(['1', '1', 'two words']);
    const cut = suggestOptions({ ...at, at: { value: 'cut' } }, options);
    expect(cut.map((o) => o.label)).toEqual(['true', 'false']);
  });
});

describe('placeStep', () => {
  const NEW = '- new: 1\n  more: 2\n';
  /** The text with the step in it; `|` marks the cursor. */
  function add(text: string) {
    const lines = text.split('\n');
    const at = Math.max(
      0,
      lines.findIndex((line) => line.includes('|')),
    );
    lines[at] = lines[at]!.replace('|', '');
    const spot = placeStep(lines, at, NEW);
    if (!spot) return undefined;
    if (spot.replace !== undefined) lines[spot.line - 1] = spot.replace;
    lines.splice(spot.line, 0, ...spot.text.trimEnd().split('\n'));
    return lines.join('\n');
  }

  it('goes after the step the cursor is in', () => {
    expect(add('actions:\n  - a: 1\n    data:\n      x: |1\n\n  - b: 2\n')).toBe(
      'actions:\n  - a: 1\n    data:\n      x: 1\n  - new: 1\n    more: 2\n\n  - b: 2\n',
    );
    expect(add('actions:\n  - if: x\n    then:\n      - a: 1|\n    else:\n      - b: 2\n')).toBe(
      'actions:\n  - if: x\n    then:\n      - a: 1\n      - new: 1\n        more: 2\n    else:\n      - b: 2\n',
    );
    // A list inside a step's data is not a list of steps.
    expect(add('sequence:\n- a: 1\n  values:\n    - 1|\n- b: 2')).toBe(
      'sequence:\n- a: 1\n  values:\n    - 1\n- new: 1\n  more: 2\n- b: 2',
    );
  });

  it('goes to the end of the file’s steps when the cursor is elsewhere', () => {
    expect(add('|alias: x\ntriggers:\n  - t: 1\nactions:\n  - a: 1\nmode: single\n')).toBe(
      'alias: x\ntriggers:\n  - t: 1\nactions:\n  - a: 1\n  - new: 1\n    more: 2\nmode: single\n',
    );
    expect(add('triggers:\n  - t: 1|\nactions:\n  - a: 1')).toContain('a: 1\n  - new: 1');
  });

  it('starts an empty list, and gives up without one', () => {
    expect(add('|alias: x\nactions: []\n')).toBe('alias: x\nactions:\n  - new: 1\n    more: 2\n');
    expect(add('actions:|\n  - a: 1\n')).toBe('actions:\n  - new: 1\n    more: 2\n  - a: 1\n');
    expect(add('alias: x|')).toBeUndefined();
  });
});

it('moduleStep writes a step', () => {
  expect(moduleStep('hub/module', { action: 'route', options: { source: 2, name: 'a: b' } })).toBe(
    `- action: module.run
  target: { entity: hub/module }
  data:
    action: route
    options: { source: 2, name: "a: b" }
`,
  );
  expect(moduleStep('hub/module', { action: 'cut' })).not.toContain('options');
});
