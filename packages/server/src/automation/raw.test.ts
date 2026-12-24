import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { AutomationConfig, ScriptConfig } from '@enlighten/core/automation';
import { linePaths, readAutomation, writeAutomation } from './raw.ts';

const EXAMPLES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../examples/dashboards',
);

const examples = ['automations', 'scripts'].flatMap((dir) =>
  readdirSync(path.join(EXAMPLES, dir))
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => `${dir}/${name}`),
);

/** What a file means: its items as the server parses them, without notes. */
function meaning(file: string, text: string): unknown {
  const schema = file.startsWith('automations/') ? AutomationConfig : ScriptConfig;
  const raw = parse(text) as unknown;
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => key !== 'notes')
          .map(([key, v]) => [key, strip(v)]),
      );
    }
    return value;
  };
  return (Array.isArray(raw) ? raw : [raw]).map((item) => strip(schema.parse(item)));
}

describe('automation files in the forms', () => {
  it('finds the examples', () => expect(examples.length).toBeGreaterThanOrEqual(5));

  it.each(examples)('%s: YAML → form → YAML keeps its meaning and its comments', (file) => {
    const text = readFileSync(path.join(EXAMPLES, file), 'utf8');
    const { value, migration, editable } = readAutomation(text);
    expect(editable).toBe(true);
    expect(migration.dropped).toEqual([]);
    const written = writeAutomation(value);
    expect(meaning(file, written)).toEqual(meaning(file, text));
    // Every comment is now a note: none is lost.
    expect(written).not.toMatch(/^\s*#/m);
    expect(migration.notes).toBeGreaterThan(0);
    for (const [, comment] of text.matchAll(/(?:^|[ \t])#[ \t]+(.+)$/gm)) {
      expect(written).toContain(comment!.trim());
    }
    // Writing again changes nothing.
    expect(writeAutomation(readAutomation(written).value)).toBe(written);
  });

  it('moves comments into notes on the routine, the step and the key', () => {
    const { value, migration } = readAutomation(
      [
        '# Everything off.',
        'alias: Room off',
        'sequence:',
        '  # Settle first.',
        '  - delay: 1s # long enough',
        '  - choose:',
        '      # The quiet way.',
        '      - conditions: "{{ true }}"',
        '        sequence: []',
        '',
      ].join('\n'),
    );
    expect(migration.notes).toBe(4);
    expect(value).toEqual({
      notes: 'Everything off.',
      alias: 'Room off',
      sequence: [
        { notes: 'Settle first.\ndelay — long enough', delay: '1s' },
        { choose: [{ notes: 'The quiet way.', conditions: '{{ true }}', sequence: [] }] },
      ],
    });
  });

  it('writes in a fixed style: notes and names first, nested steps last, quotes where YAML would misread', () => {
    const text = writeAutomation({
      triggers: [{ at: '09:55', trigger: 'time', weekday: ['sun'] }],
      alias: 'Lock',
      actions: [
        {
          then: [{ data: { on: true }, target: { entity: 'lock' }, action: 'switch.set' }],
          if: [{ state: 'on', entity: 'amp', condition: 'state' }],
          alias: 'Only when on',
          notes: 'Why',
        },
        { wait_template: "{{ state('x') == 'on' }}", timeout: '5s' },
      ],
    });
    expect(text).toBe(
      [
        'alias: Lock',
        'triggers:',
        '  - trigger: time',
        "    at: '09:55'",
        '    weekday: [ sun ]',
        'actions:',
        '  - notes: Why',
        '    alias: Only when on',
        '    if:',
        '      - condition: state',
        '        entity: amp',
        "        state: 'on'",
        '    then:',
        '      - action: switch.set',
        '        target: { entity: lock }',
        '        data: { on: true }',
        `  - wait_template: "{{ state('x') == 'on' }}"`,
        '    timeout: 5s',
        '',
      ].join('\n'),
    );
  });

  it('keeps includes as links', () => {
    const { value } = readAutomation('alias: A\nsequence: !include ../shared/steps.yaml\n');
    expect(value).toEqual({ alias: 'A', sequence: { $include: '../shared/steps.yaml' } });
    expect(writeAutomation(value)).toBe('alias: A\nsequence: !include ../shared/steps.yaml\n');
  });

  it('says when a file is not the editor’s', () => {
    expect(readAutomation('editor: false\nalias: A\nsequence: []\n').editable).toBe(false);
    expect(readAutomation('- id: a\n  editor: false\n  sequence: []\n').editable).toBe(false);
  });

  it('maps lines to what they are about', () => {
    const lines = linePaths('alias: A\nsequence:\n  - delay: 1s\n    alias: Wait\n');
    expect(lines.slice(0, 4)).toEqual([
      ['alias'],
      ['sequence'],
      ['sequence', 0, 'delay'],
      ['sequence', 0, 'alias'],
    ]);
  });
});
