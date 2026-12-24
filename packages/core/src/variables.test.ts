import { describe, expect, it } from 'vitest';
import {
  checkVariableValue,
  initialValue,
  normalizeDateTime,
  repairVariableValue,
  VariableDefinitionSchema,
  type VariableDefinition,
  type VariableDefinitionInput,
} from './variables.ts';

const def = (input: VariableDefinitionInput): VariableDefinition =>
  VariableDefinitionSchema.parse(input);

describe('variable definitions', () => {
  it('check each type’s settings', () => {
    const bad = (input: Record<string, unknown>) =>
      VariableDefinitionSchema.safeParse({ id: 'x', name: 'X', ...input }).success;
    expect(bad({ type: 'number', min: 5, max: 5 })).toBe(false);
    expect(bad({ type: 'choice', options: [] })).toBe(false);
    expect(bad({ type: 'choice', options: ['A', 'A'] })).toBe(false);
    expect(bad({ type: 'datetime', hasDate: false, hasTime: false })).toBe(false);
    expect(bad({ type: 'text', pattern: '(' })).toBe(false);
    expect(bad({ type: 'boolean', change: 'panels' })).toBe(false);
    expect(bad({ type: 'boolean', initial: 3 })).toBe(false);
    expect(bad({ type: 'boolean', id: '1abc' })).toBe(false);
    expect(bad({ type: 'boolean', change: 'panels', panels: ['Booth'] })).toBe(true);
    expect(def({ id: 'x', name: 'X', type: 'boolean' }).change).toBe('anyone');
  });

  it('start from the initial value or a sensible one', () => {
    expect(initialValue(def({ id: 'x', name: 'X', type: 'boolean' }))).toBe(false);
    expect(initialValue(def({ id: 'x', name: 'X', type: 'number', min: 10, max: 20 }))).toBe(10);
    expect(initialValue(def({ id: 'x', name: 'X', type: 'number', min: -5, max: 5 }))).toBe(0);
    expect(initialValue(def({ id: 'x', name: 'X', type: 'choice', options: ['A', 'B'] }))).toBe(
      'A',
    );
    expect(
      initialValue(def({ id: 'x', name: 'X', type: 'choice', options: ['A', 'B'], initial: 'B' })),
    ).toBe('B');
  });
});

describe('variable values', () => {
  const number = def({ id: 'n', name: 'N', type: 'number', min: 0, max: 1, step: 0.1 });
  it('snap numbers to their step without float noise', () => {
    expect(checkVariableValue(number, 0.30000000000000004)).toEqual({ ok: true, value: 0.3 });
    expect(checkVariableValue(number, 0.74)).toEqual({ ok: true, value: 0.7 });
    expect(checkVariableValue(number, '0.5').ok).toBe(false);
    expect(repairVariableValue(number, 7)).toBe(1);
  });

  it('keep dates and times in one comparable shape', () => {
    const both = { hasDate: true, hasTime: true };
    expect(normalizeDateTime('2027-01-03T09:05:59', both)).toBe('2027-01-03T09:05');
    expect(normalizeDateTime('2027-01-03', both)).toBe('2027-01-03T00:00');
    expect(normalizeDateTime('09:05', both)).toBeUndefined();
    expect(normalizeDateTime('2027-02-30', { hasDate: true, hasTime: false })).toBeUndefined();
    expect(normalizeDateTime('2027-01-03T09:05', { hasDate: false, hasTime: true })).toBe('09:05');
    expect(normalizeDateTime('24:00', { hasDate: false, hasTime: true })).toBeUndefined();
    // With an offset, turned into local time.
    const utc = normalizeDateTime('2027-01-03T12:00:00Z', both)!;
    const local = new Date(Date.UTC(2027, 0, 3, 12));
    expect(utc).toBe(
      `${local.getFullYear()}-01-0${local.getDate()}T${String(local.getHours()).padStart(2, '0')}:00`,
    );
    const time = def({ id: 't', name: 'T', type: 'datetime', hasDate: false, hasTime: true });
    expect(repairVariableValue(time, '2027-01-03T09:05')).toBe('09:05');
    expect(checkVariableValue(time, null)).toEqual({ ok: true, value: null });
  });

  it('cut text to a new length and fall back to the initial value', () => {
    const text = def({ id: 't', name: 'T', type: 'text', maxLength: 4, initial: 'abc' });
    expect(repairVariableValue(text, 'abcdef')).toBe('abcd');
    const choice = def({ id: 'c', name: 'C', type: 'choice', options: ['A', 'B'], initial: 'B' });
    expect(repairVariableValue(choice, 'Gone')).toBe('B');
  });
});
