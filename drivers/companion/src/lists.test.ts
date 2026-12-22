import { describe, expect, it } from 'vitest';
import { readValue } from './api.ts';
import { locationText, parseButtons, parseVariables } from './lists.ts';

describe('the variables setting', () => {
  it('reads names with or without $()', () => {
    expect(
      parseVariables('atem:pgm1_input, $(custom:Cue)\n$(internal:custom_old) atem:pgm1_input'),
    ).toEqual([
      { key: 'atem.pgm1_input', connection: 'atem', name: 'pgm1_input' },
      { key: 'custom.cue', connection: undefined, name: 'Cue' },
      { key: 'custom.old', connection: undefined, name: 'old' },
    ]);
    expect(parseVariables('')).toEqual([]);
  });

  it('refuses what is not a variable, and names that would share an entity', () => {
    expect(() => parseVariables('pgm1_input')).toThrow('isn’t a variable');
    expect(() => parseVariables('ATEM:a, atem:a')).toThrow('too alike');
  });
});

describe('the live buttons setting', () => {
  const size = { rows: 2, columns: 3 };
  const parse = (text: string) => parseButtons(text, size).map(locationText);

  it('reads pages, buttons and blocks, each button once', () => {
    expect(parse('2')).toEqual(['2/0/0', '2/0/1', '2/0/2', '2/1/0', '2/1/1', '2/1/2']);
    expect(parse('1/0/7, 1/0/7')).toEqual(['1/0/7']);
    expect(parse('1/0/1 - 1/1/2')).toEqual(['1/0/1', '1/0/2', '1/1/1', '1/1/2']);
    expect(parse('')).toEqual([]);
  });

  it('refuses mistakes', () => {
    expect(() => parse('1/2')).toThrow('isn’t a page');
    expect(() => parse('0/1/1')).toThrow('pages start at 1');
    expect(() => parse('1/0/0-2/0/0')).toThrow('one page');
    expect(() => parse('1/1/1-1/0/0')).toThrow('top left');
    expect(() => parse('1/0/0-1/999/999')).toThrow('More than');
  });
});

describe('a variable’s value', () => {
  it('is a number only when written as one', () => {
    expect(readValue('text/html', '7')).toBe(7);
    expect(readValue('text/html', '-1.5')).toBe(-1.5);
    for (const text of ['007', '1.0', '', ' ', 'Infinity', 'Camera 1']) {
      expect(readValue('text/html', text)).toBe(text);
    }
  });

  it('keeps true, false and null, and shows anything else as text', () => {
    expect(readValue('application/json; charset=utf-8', 'true')).toBe(true);
    expect(readValue('application/json', 'null')).toBe(null);
    expect(readValue('application/json', '{"a":1}')).toBe('{"a":1}');
  });
});
