import { describe, expect, it } from 'vitest';
import { validateConfig, validateConfigFields } from '@enlighten/core';
import {
  FEEDBACKS_FIELD,
  VARIABLES_FIELD,
  moduleSettings,
  resolveOptions,
  settingsForm,
  type RawField,
} from './fields.ts';
import { parseFeedbacks, variableFilter } from './watched.ts';

const SOURCES = [
  { id: 1, label: 'Camera 1' },
  { id: 'pp', label: 'ProPresenter' },
];
const FIELDS: RawField[] = [
  { type: 'static-text', id: 'info', label: 'Info', value: 'See <a href="x">this</a><br>page' },
  { type: 'static-text', id: 'info', label: 'Info', value: 'Again' },
  { type: 'bonjour-device', id: 'bonjour', label: 'Found' },
  { type: 'textinput', id: 'host', label: 'IP', regex: '/^[0-9.]+$/', required: true },
  { type: 'textinput', id: 'other', label: 'Other', minLength: 1, isVisibleExpression: '1 == 2' },
  { type: 'textinput', id: 'odd', label: 'Odd', regex: 'not a pattern' },
  { type: 'textinput', id: 'pass', label: 'Password' },
  { type: 'secret-text', id: 'key', label: 'Key' },
  { type: 'number', id: 'port', label: 'Port', default: 0, min: 1, max: 65535 },
  { type: 'dropdown', id: 'model', label: 'Model', choices: SOURCES, default: 'gone' },
  { type: 'dropdown', id: 'custom', label: 'C', choices: SOURCES, default: 1, allowCustom: true },
  { type: 'multidropdown', id: 'inputs', label: 'Inputs', choices: SOURCES, default: [1] },
  { type: 'colorpicker', id: 'color', label: 'Colour', default: 255 },
];

describe('the settings form', () => {
  const form = settingsForm(FIELDS);
  const field = (id: string) => form.find((f) => f.id === id);

  it('is one the server accepts', () => {
    expect(validateConfigFields(form)).toMatchObject({ ok: true });
    expect(form.slice(-2).map((f) => f.id)).toEqual([VARIABLES_FIELD, FEEDBACKS_FIELD]);
  });

  it('shows what it can, and leaves out what it cannot', () => {
    expect(field('info')).toMatchObject({ value: 'See this page' });
    expect(form.filter((f) => f.label === 'Info')).toHaveLength(2);
    expect(field('bonjour')).toBeUndefined();
    expect(field('color')).toBeUndefined();
    expect(field('host')).toMatchObject({ minLength: 1, regex: '/^[0-9.]+$/' });
    // Companion would hide this one, so nobody can be made to fill it in.
    expect(field('other')).not.toHaveProperty('minLength');
    expect(field('odd')).not.toHaveProperty('regex');
    expect(field('pass')!.type).toBe('secret-text');
    expect(field('port')).toMatchObject({ default: 1 });
    expect(field('model')).toMatchObject({ default: 1 });
    expect(field('custom')).toMatchObject({ type: 'textinput', default: '1' });
    expect(field('inputs')).toMatchObject({ type: 'textinput', default: '1' });
  });

  it('goes back to the module in the form it expects', () => {
    const saved = validateConfig(
      form,
      { host: '10.0.0.1', model: 'pp', custom: '1', inputs: '1, pp' },
      { pass: 'x', key: 'y' },
    );
    if (!saved.ok) throw new Error(JSON.stringify(saved.errors));
    expect(moduleSettings(FIELDS, saved.value.config, saved.value.secrets)).toEqual({
      config: {
        host: '10.0.0.1',
        other: '',
        odd: '',
        pass: 'x',
        port: 1,
        model: 'pp',
        custom: 1,
        inputs: [1, 'pp'],
        color: 255,
      },
      secrets: { key: 'y' },
    });
  });
});

describe('options', () => {
  const OPTIONS: RawField[] = [
    { type: 'static-text', id: 'note' },
    { type: 'dropdown', id: 'source', choices: SOURCES, default: 1 },
    { type: 'number', id: 'level', default: 5, min: 0, max: 10 },
    { type: 'checkbox', id: 'cut', default: false },
    { type: 'textinput', id: 'text', default: '' },
    { type: 'multidropdown', id: 'many', choices: SOURCES, default: [] },
    { type: 'colorpicker', id: 'color', default: 0 },
  ];

  it('are completed with defaults and turned into the right types', () => {
    expect(resolveOptions(OPTIONS, {})).toEqual({
      source: 1,
      level: 5,
      cut: false,
      text: '',
      many: [],
      color: 0,
    });
    expect(
      resolveOptions(OPTIONS, {
        source: '1',
        level: '7',
        cut: 'true',
        text: 3,
        many: 'pp',
        color: '#ff0000',
      }),
    ).toEqual({ source: 1, level: 7, cut: true, text: '3', many: ['pp'], color: 0xff0000 });
  });

  it.each([
    [{ sauce: 1 }, 'no option “sauce”. Options: source, level'],
    [{ source: 9 }, 'one of: 1 (Camera 1), pp (ProPresenter)'],
    [{ level: 11 }, 'a number from 0 to 10'],
    [{ level: '' }, 'a number from 0 to 10'],
    [{ level: null }, 'a number from 0 to 10'],
    [{ cut: 'yes' }, 'true or false'],
    [{ text: {} }, 'text'],
    [{ many: [9] }, 'any of'],
  ])('refuses %j', (given, message) => {
    expect(() => resolveOptions(OPTIONS, given)).toThrow(message);
  });
});

describe('our own settings', () => {
  it('picks variables by name', () => {
    const wanted = variableFilter('output_*, PGM.1');
    expect(['output_1', 'pgm.1', 'pgmx1', 'my_output_1'].map(wanted)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(variableFilter('')('x')).toBe(false);
    expect(variableFilter('*')('x')).toBe(true);
  });

  it('reads feedbacks', () => {
    expect(
      parseFeedbacks('LED live = input_bg input=2 output=1; b=take; c = t text="a; b"'),
    ).toEqual([
      { name: 'led-live', feedbackId: 'input_bg', options: { input: '2', output: '1' } },
      { name: 'b', feedbackId: 'take', options: {} },
      { name: 'c', feedbackId: 't', options: { text: 'a; b' } },
    ]);
    expect(parseFeedbacks(' ; ')).toEqual([]);
    expect(() => parseFeedbacks('input_bg')).toThrow("Can't read");
    expect(() => parseFeedbacks('a = b input')).toThrow("Can't read");
    expect(() => parseFeedbacks('a = b; A = c')).toThrow('Two feedbacks');
  });
});
