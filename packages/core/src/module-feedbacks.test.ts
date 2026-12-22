import { describe, expect, it } from 'vitest';
import { validateConfig, type ConfigField } from './config.ts';
import { formatFeedbacks, parseFeedbacks } from './module-feedbacks.ts';

describe('feedbacks to watch', () => {
  it('are read from text', () => {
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
    expect(() => parseFeedbacks('a = b x="open')).toThrow("Can't read");
    expect(() => parseFeedbacks('a = b; A = c')).toThrow('Two feedbacks');
  });

  it('come back the same after being written', () => {
    const texts = ['1', '', 'two words', 'a;b', 'say "hi"', 'C:\\dir\\', '\\"', 'x=y', 'é', 'a\nb'];
    const feedbacks = [
      {
        name: 'all',
        feedbackId: 'f',
        options: Object.fromEntries(texts.map((t, i) => [`o${i}`, t])),
      },
      { name: 'none', feedbackId: 'g', options: {} },
    ];
    expect(parseFeedbacks(formatFeedbacks(feedbacks))).toEqual(feedbacks);
    expect(formatFeedbacks([{ name: 'a', feedbackId: 'b', options: { c: '1' } }])).toBe(
      'a = b c=1',
    );
  });

  it('are refused in settings when they cannot be read', () => {
    const fields: ConfigField[] = [
      { type: 'textinput', id: 'f', label: 'Feedbacks', editor: 'module-feedbacks' },
    ];
    expect(validateConfig(fields, { f: 'a = b' }).ok).toBe(true);
    expect(validateConfig(fields, {}).ok).toBe(true);
    const unfinished = formatFeedbacks([{ name: 'a', feedbackId: '', options: {} }]);
    expect(validateConfig(fields, { f: unfinished })).toEqual({
      ok: false,
      errors: { f: expect.stringContaining('Choose what “a” watches') as string },
    });
  });
});
