import { describe, expect, it } from 'vitest';
import {
  cardOf,
  duplicate,
  localProblems,
  moved,
  newStep,
  placeProblems,
  retryTargets,
  setIn,
  STEP_KINDS,
  stepKind,
  stepSummary,
} from './model.ts';

describe('the automation form model', () => {
  it('sets values by path, dropping keys set to undefined', () => {
    const value = { alias: 'A', sequence: [{ delay: '1s', alias: 'x' }] };
    expect(setIn(value, ['sequence', 0, 'delay'], '2s')).toEqual({
      alias: 'A',
      sequence: [{ delay: '2s', alias: 'x' }],
    });
    expect(setIn(value, ['sequence', 0, 'alias'], undefined)).toEqual({
      alias: 'A',
      sequence: [{ delay: '1s' }],
    });
    // The original is untouched.
    expect(value.sequence[0]!.delay).toBe('1s');
  });

  it('moves and duplicates steps, without copying the id', () => {
    expect(moved(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(duplicate({ id: 'x', alias: 'Wait', delay: '1s' })).toEqual({
      alias: 'Wait (copy)',
      delay: '1s',
    });
  });

  it('knows every kind of step, and starts each as one of that kind', () => {
    for (const [kind] of STEP_KINDS) expect(stepKind(newStep(kind))).toBe(kind);
    expect(stepKind({ action: 'run.start', target: { entity: 'script.room_off' } })).toBe('script');
    expect(stepKind({ mystery: true })).toBe('unknown');
    expect(stepSummary({ action: 'mute.set', target: { entity: ['vip1', 'vip2'] } })).toBe(
      'mute.set → vip1, vip2',
    );
  });

  it('offers earlier steps of the same list for retry_from, nearest first', () => {
    const list = [
      { id: 'wake', alias: 'Waking' },
      { alias: 'Power' },
      { wait_template: '{{ 1 }}' },
    ];
    expect(retryTargets(list, 2, true)).toEqual(['Power', 'Waking', 'wake']);
    expect(retryTargets(list, 2, false)).toEqual(['Power', 'Waking']);
  });

  it('finds the card a problem belongs to', () => {
    expect(cardOf(['sequence', 3, 'then', 0, 'data', 'level'], false)).toEqual([
      'sequence',
      3,
      'then',
      0,
    ]);
    expect(cardOf(['alias'], false)).toEqual([]);
    expect(cardOf([1, 'triggers', 0, 'at'], true)).toEqual([1, 'triggers', 0]);
  });

  it('finds what the server would about retries, at the wait', () => {
    const problems = localProblems('script', {
      sequence: [
        { wait_template: "{{ state('x') == 'on' }}", timeout: '5s', on_timeout: 'retry' },
        {
          sequence: [
            { delay: '1s', alias: 'Settle' },
            { wait_template: '{{ true }}', timeout: '5s', on_timeout: 'retry', retry_from: 'Nope' },
          ],
        },
      ],
    });
    expect(problems.map((p) => [p.path, p.message.split('.')[0]])).toEqual([
      [
        ['sequence', 0, 'on_timeout'],
        'on_timeout: retry resends the step before the wait, and there is none',
      ],
      [
        ['sequence', 1, 'sequence', 1, 'retry_from'],
        'retry_from: no earlier step in the same list has the alias "Nope"',
      ],
    ]);
  });

  it('reports schema errors at their key', () => {
    const problems = localProblems('automation', {
      triggers: [{ trigger: 'time', at: '25:00' }],
      actions: [],
    });
    expect(problems[0]!.path).toEqual(['triggers', 0, 'at']);
  });

  it('places the server’s problems by line, once each', () => {
    const lines = [['alias'], ['sequence'], ['sequence', 0, 'action'], null];
    const local = [{ severity: 'error' as const, message: 'bad', path: ['sequence', 0, 'x'] }];
    const placed = placeProblems(
      'scripts/a.yaml',
      [
        {
          severity: 'error',
          message: '"nope" is not a capability',
          file: 'scripts/a.yaml',
          line: 3,
        },
        { severity: 'error', message: 'sequence.0.x: bad', file: 'scripts/a.yaml', line: 3 },
        { severity: 'warning', message: 'Somewhere else', file: 'scripts/b.yaml', line: 1 },
        { severity: 'error', message: 'Whole file', file: 'scripts/a.yaml' },
      ],
      lines,
      local,
    );
    expect(placed).toEqual([
      local[0],
      { severity: 'error', message: '"nope" is not a capability', path: ['sequence', 0, 'action'] },
      { severity: 'warning', message: 'Somewhere else', file: 'scripts/b.yaml' },
      { severity: 'error', message: 'Whole file', path: undefined },
    ]);
  });
});
