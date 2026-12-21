import { describe, expect, it } from 'vitest';
import { validateCapabilityEvent, validateEventFilter } from './capabilities.ts';
import { anyListenerMatches, matchEvent } from './events.ts';

describe('matchEvent', () => {
  const note = { type: 'noteOn', channel: 3, note: 19, velocity: 100, value: 100 };

  it('matches the fields a filter gives, one value or any of a list', () => {
    expect(matchEvent({}, note)).toBe(true);
    expect(matchEvent({ type: 'noteOn', channel: 3, note: 19 }, note)).toBe(true);
    expect(matchEvent({ note: [18, 19] }, note)).toBe(true);
    expect(matchEvent({ note: 20 }, note)).toBe(false);
    expect(matchEvent({ controller: 7 }, note)).toBe(false);
  });

  it('compares text without case, and numbers with text', () => {
    const gpi = { command: 'GPI', args: '5', text: 'GPI 5' };
    expect(matchEvent({ text: 'gpi 5' }, gpi)).toBe(true);
    expect(matchEvent({ command: 'GPI', args: 5 }, gpi)).toBe(true);
    expect(matchEvent({ args: [4, 6] }, gpi)).toBe(false);
  });

  it('matches above and below only when the value enters the range', () => {
    const dmx = (value: number, previous?: number) => ({
      universe: 0,
      channel: 512,
      value,
      ...(previous === undefined ? {} : { previous }),
    });
    const filter = { channel: 512, above: 127 };
    expect(matchEvent(filter, dmx(200, 100))).toBe(true);
    expect(matchEvent(filter, dmx(210, 200))).toBe(false);
    expect(matchEvent(filter, dmx(100, 200))).toBe(false);
    // With nothing to compare, a value in range matches.
    expect(matchEvent(filter, dmx(200))).toBe(true);
    expect(matchEvent({ channel: 512, above: 10, below: 20 }, dmx(15, 25))).toBe(true);
  });

  it('finds a subscription for the right entity and capability', () => {
    const subscriptions = [{ key: 'midi', capability: 'midi' as const, filters: [{ note: 19 }] }];
    expect(anyListenerMatches(subscriptions, 'midi', 'midi', note)).toBe(true);
    expect(anyListenerMatches(subscriptions, 'other', 'midi', note)).toBe(false);
    expect(anyListenerMatches([], 'midi', 'midi', note)).toBe(false);
  });
});

describe('event schemas', () => {
  it('check what drivers report', () => {
    expect(validateCapabilityEvent('midi', { type: 'noteOn', channel: 1, note: 60 }).ok).toBe(true);
    expect(validateCapabilityEvent('midi', { type: 'noteOn', channel: 17 }).ok).toBe(false);
    expect(validateCapabilityEvent('dmx', { universe: 0, channel: 1, value: 300 }).ok).toBe(false);
    expect(validateCapabilityEvent('mute', {}).ok).toBe(false);
  });

  it('check trigger filters', () => {
    expect(validateEventFilter('dmx', { channel: [1, 2], above: 10 }).ok).toBe(true);
    // A DMX trigger must say which channel: every channel would fire on every fade.
    expect(validateEventFilter('dmx', { universe: 0 }).ok).toBe(false);
    expect(validateEventFilter('midi', { note: 128 }).ok).toBe(false);
  });
});
