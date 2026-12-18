/**
 * Parser tests. Inputs are the examples from Renewed Vision's ProPresenter API document unless
 * a test says otherwise, so these prove we read the document as written, not that ProPresenter
 * sends exactly this. That needs a real ProPresenter.
 */
import { describe, expect, it } from 'vitest';
import {
  UpdateStreamParser,
  currentLookIndex,
  currentSlideText,
  keySegment,
  normalizeUrl,
  parseIdList,
  parseRejectedUrls,
  parseSlideIndex,
  parseTimeText,
  parseTimerConfigs,
  parseTimerStatuses,
  parseTransportItem,
  parseVersion,
  timerMotion,
} from './protocol.ts';

describe('update stream', () => {
  const update = (url: string, data: unknown) => JSON.stringify({ url, data });

  it('splits updates separated by CRLF pairs, as documented', () => {
    const parser = new UpdateStreamParser();
    const text = `${update('/v1/timer/video_countdown', '00:00:01')}\r\n\r\n${update('status/slide', { current: { text: 'a}{"' } })}\r\n\r\n`;
    expect(parser.push(text)).toEqual([
      { url: 'timer/video_countdown', data: '00:00:01' },
      { url: 'status/slide', data: { current: { text: 'a}{"' } } },
    ]);
  });

  it('reassembles an update split across chunks at any point', () => {
    const text = `${update('timers/current', [{ time: '00:00:05' }])}\r\n\r\n${update('look/current', { id: { uuid: 'x' } })}`;
    for (let cut = 1; cut < text.length; cut++) {
      const parser = new UpdateStreamParser();
      const got = [...parser.push(text.slice(0, cut)), ...parser.push(text.slice(cut))];
      expect(got.map((u) => u.url)).toEqual(['timers/current', 'look/current']);
    }
  });

  it('does not depend on the separator', () => {
    const parser = new UpdateStreamParser();
    const got = parser.push(`${update('a', 1)}${update('b', 2)}\n${update('c', 3)}`);
    expect(got.map((u) => u.url)).toEqual(['a', 'b', 'c']);
  });

  it('reports and skips malformed objects', () => {
    const parser = new UpdateStreamParser();
    const bad: string[] = [];
    const got = parser.push(`{"no_url": 1}\r\n\r\n${update('a', 1)}`, (raw) => bad.push(raw));
    expect(got).toEqual([{ url: 'a', data: 1 }]);
    expect(bad).toEqual(['{"no_url": 1}']);
  });

  it('normalizes URLs and reads the rejected-URL list of a 400', () => {
    expect(normalizeUrl('/v1/timers/current')).toBe('timers/current');
    expect(normalizeUrl('timers/current?chunked=true')).toBe('timers/current');
    expect(parseRejectedUrls(['/this_is_not_a_valid_url', '/v1/audio/playlist/0', 7])).toEqual([
      'this_is_not_a_valid_url',
      'audio/playlist/0',
    ]);
    expect(parseRejectedUrls({})).toEqual([]);
  });
});

describe('timers', () => {
  it('parses time text in every documented form', () => {
    expect(parseTimeText('00:00:01')).toBe(1_000);
    expect(parseTimeText('00:00:01.00')).toBe(1_000);
    expect(parseTimeText('00:21:43')).toBe(1_303_000);
    expect(parseTimeText('-00:00:02')).toBe(-2_000);
    expect(parseTimeText('01:00:00.5')).toBe(3_600_500);
    expect(parseTimeText('soon')).toBeUndefined();
    expect(parseTimeText(5)).toBeUndefined();
  });

  it('reads the three timer kinds from GET /v1/timers', () => {
    const example = [
      {
        id: { uuid: '942C3FC3-C4B2-44F7-A55D-4CC913BB8A5D', name: 'Countdown Timer', index: 0 },
        allows_overrun: true,
        countdown: { duration: 300 },
      },
      {
        id: { uuid: '942C3FC3-C4B2-44F7-A55D-4CC913BB8A5E', name: 'Countdown To Time', index: 0 },
        allows_overrun: true,
        count_down_to_time: { time_of_day: 3600, period: 'pm' },
      },
      {
        id: { uuid: '942C3FC3-C4B2-44F7-A55D-4CC913BB8A5F', name: 'Elapsed Timer', index: 0 },
        allows_overrun: true,
        elapsed: { start_time: 0, end_time: 120 },
      },
      { id: { uuid: 'no-kind', name: 'Broken', index: 3 }, allows_overrun: false },
    ];
    expect(parseTimerConfigs(example).map((t) => [t.id.name, t.kind, t.durationMs])).toEqual([
      ['Countdown Timer', 'countdown', 300_000],
      ['Countdown To Time', 'count_down_to_time', undefined],
      ['Elapsed Timer', 'elapsed', 120_000],
    ]);
  });

  it('reads GET /v1/timers/current, including the undocumented "overrun" state', () => {
    const example = [
      {
        id: { uuid: 'ad19b83b-ee4d-4cfe-9280-220cc9330262', name: 'Countdown Timer', index: 0 },
        time: '00:00:01',
        state: 'stopped',
      },
      {
        id: { uuid: 'ad19b83b-ee4d-4cfe-9280-220cc9330262', name: 'Countdown To Time', index: 0 },
        time: '-00:00:02',
        state: 'overrun',
      },
      {
        id: { uuid: 'ad19b83b-ee4d-4cfe-9280-220cc9330262', name: 'Elapsed Timer', index: 0 },
        time: '00:21:43',
        state: 'running',
      },
      { id: { uuid: 'x', name: 'Odd', index: 1 }, time: '00:00:00', state: 'exploded' },
    ];
    expect(parseTimerStatuses(example).map((t) => [t.ms, t.state])).toEqual([
      [1_000, 'stopped'],
      [-2_000, 'overrunning'],
      [1_303_000, 'running'],
    ]);
  });

  it('knows which states move and which have overrun', () => {
    expect(timerMotion('running')).toEqual({ running: true, overrun: false });
    expect(timerMotion('overrunning')).toEqual({ running: true, overrun: true });
    expect(timerMotion('overran')).toEqual({ running: false, overrun: true });
    expect(timerMotion('complete')).toEqual({ running: false, overrun: false });
    expect(timerMotion('stopped')).toEqual({ running: false, overrun: false });
  });
});

describe('other responses', () => {
  it('reads ids, accepting the clear-group example that says id instead of uuid', () => {
    expect(
      parseIdList([
        { id: { uuid: '3C39C433-5C18-4F51-B357-55BB870227C4', name: 'Macro', index: 3 } },
        { id: { id: '942C3FC3-C4B2-44F7-A55D-4CC913BB8A5D', name: 'Clear Group', index: 3 } },
        { id: { name: 'no uuid' } },
        'junk',
      ]).map((i) => i.uuid),
    ).toEqual(['3C39C433-5C18-4F51-B357-55BB870227C4', '942C3FC3-C4B2-44F7-A55D-4CC913BB8A5D']);
    expect(parseIdList(null)).toEqual([]);
  });

  it('makes entity key segments from UUIDs', () => {
    expect(keySegment('942C3FC3-C4B2-44F7-A55D-4CC913BB8A5D')).toBe(
      '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5d',
    );
    expect(keySegment('A B/C')).toBe('a-b-c');
  });

  it('reads the live look index', () => {
    expect(
      currentLookIndex({
        id: { uuid: '42C3FC3-C4B2-44F7-A55D-4CC913BB8A5C', name: 'Look', index: 0 },
        screens: [],
      }),
    ).toBe(0);
    expect(currentLookIndex(null)).toBeUndefined();
  });

  it('reads the slide index and the current slide text', () => {
    expect(
      parseSlideIndex({
        presentation_index: {
          index: 2,
          presentation_id: {
            uuid: '3C39C433-5C18-4F51-B357-55BB870227C4',
            name: 'Amazing Grace',
            index: 2,
          },
        },
      }),
    ).toEqual({ presentation: 'Amazing Grace', index: 2 });
    expect(parseSlideIndex({ presentation_index: null })).toBeUndefined();
    // ProPresenter 22.0.1 adds cue counts the document doesn't list.
    expect(
      parseSlideIndex({
        presentation_index: {
          index: 1,
          presentation_id: { uuid: 'cfe05d27', name: 'Angels we have heard on high', index: 0 },
          total_cues: 17,
          remaining_cues: 15,
        },
      }),
    ).toEqual({ presentation: 'Angels we have heard on high', index: 1, total: 17 });
    expect(currentSlideText({ current: { text: 'in reply\r\nand the mountains' } })).toBe(
      'in reply\nand the mountains',
    );

    expect(
      currentSlideText({
        current: {
          text: 'Amazing Grace, how sweet the sound\nThat saved a wretch like me.',
          notes: 'Start quiet, leave open',
          uuid: '1C43092A-B254-45F0-8F8A-9A8FEE26F4DE',
        },
        next: { text: 'I once was lost', notes: '', uuid: '242BAEBB' },
      }),
    ).toBe('Amazing Grace, how sweet the sound\nThat saved a wretch like me.');
    expect(currentSlideText({})).toBeUndefined();
  });

  it('reads transport items, by duration or length', () => {
    expect(
      parseTransportItem({
        is_playing: true,
        uuid: '942C3FC3-C4B2-44F7-A55D-4CC913BB8A5D',
        name: 'Amazing Grace',
        artist: 'John Newton',
        audio_only: true,
        duration: 112.5,
      }),
    ).toEqual({ playing: true, name: 'Amazing Grace', artist: 'John Newton', durationMs: 112_500 });
    expect(parseTransportItem({ is_playing: false, name: 'x', artist: null, length: 2 })).toEqual({
      playing: false,
      name: 'x',
      durationMs: 2_000,
    });
    expect(parseTransportItem({ name: 'no state' })).toBeUndefined();
    // What ProPresenter 22.0.1 sends for an empty layer.
    expect(
      parseTransportItem({
        is_playing: false,
        uuid: '',
        name: '',
        artist: '',
        audio_only: false,
        duration: 0.0,
      }),
    ).toBeUndefined();
  });

  it('reads GET /version', () => {
    expect(
      parseVersion({
        name: 'Main sanctuary Pro7 machine',
        platform: 'win',
        os_version: '10.0.19043',
        host_description: 'ProPresenter 7.8.1',
        api_version: 'v1',
      }),
    ).toEqual({
      name: 'Main sanctuary Pro7 machine',
      hostDescription: 'ProPresenter 7.8.1',
      apiVersion: 'v1',
    });
    expect(parseVersion({ name: 'x' })).toBeUndefined();
  });
});
