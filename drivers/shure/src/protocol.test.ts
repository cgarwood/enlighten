/** Checked against the examples in Shure's documents, not against a receiver. */
import { describe, expect, it } from 'vitest';
import {
  ShureParser,
  applyReport,
  batteryPercent,
  packState,
  parseMessage,
  parseSample,
  rfBars,
  setMeterRate,
  type Channel,
} from './protocol.ts';

const channelOf = (reports: Record<string, string>): Channel => {
  const channel: Channel = {};
  for (const [property, value] of Object.entries(reports)) applyReport(channel, property, value);
  return channel;
};

describe('messages', () => {
  it('reads reports, samples and errors', () => {
    expect(parseMessage(' REP 1 CHAN_NAME {Lead Vox   } ')).toEqual({
      type: 'report',
      channel: 1,
      property: 'CHAN_NAME',
      value: 'Lead Vox',
    });
    expect(parseMessage(' REP MODEL {AD4Q-A   } ')).toEqual({
      type: 'report',
      channel: null,
      property: 'MODEL',
      value: 'AD4Q-A',
    });
    expect(parseMessage(' SAMPLE 1 ALL 102 102 086 ')).toEqual({
      type: 'sample',
      channel: 1,
      fields: ['102', '102', '086'],
    });
    expect(parseMessage(' REP ERR ')).toEqual({ type: 'error' });
    expect(parseMessage(' nonsense ')).toBeUndefined();
    expect(setMeterRate(2, 200)).toBe('< SET 2 METER_RATE 00200 >');
  });

  it('splits a stream anywhere, and allows brackets inside names', () => {
    const stream = '< REP 1 CHAN_NAME {<A>-1   } >\r\n< REP 1 AUDIO_MUTE ON >< REP 2 AUDIO';
    const whole = new ShureParser().push(stream);
    const parser = new ShureParser();
    expect([...stream].flatMap((char) => parser.push(char))).toEqual(whole);
    expect(whole).toMatchObject([{ value: '<A>-1' }, { property: 'AUDIO_MUTE', value: 'ON' }]);
    expect(parser.push('_MUTE OFF >')).toMatchObject([{ channel: 2, value: 'OFF' }]);
  });

  it('recovers from a stream that never ends a message', () => {
    const parser = new ShureParser();
    expect(parser.push(`< REP 1 CHAN_NAME {${'x'.repeat(5_000)}`)).toEqual([]);
    expect(parser.push('< REP 1 AUDIO_MUTE ON >')).toHaveLength(1);
  });
});

describe('channels', () => {
  it('reads both families of property names', () => {
    expect(channelOf({ BATT_CHARGE: '088', BATT_RUN_TIME: '00125', FREQUENCY: '578350' })).toEqual({
      batteryPercent: 88,
      batteryMinutes: 125,
      frequencyMHz: 578.35,
    });
    expect(
      channelOf({ TX_BATT_CHARGE_PERCENT: '088', TX_BATT_MINS: '00125', FREQUENCY: '0578350' }),
    ).toEqual({ batteryPercent: 88, batteryMinutes: 125, frequencyMHz: 578.35 });
  });

  it('takes the battery from the bars when there is no percentage', () => {
    expect(batteryPercent(channelOf({ BATT_CHARGE: '255', BATT_BARS: '003' }))).toBe(60);
    expect(batteryPercent(channelOf({ BATT_CHARGE: '000', BATT_BARS: '003' }))).toBe(0);
    expect(batteryPercent(channelOf({ TX_BATT_BARS: '255' }))).toBeNull();
    for (const unknown of ['65533', '65534', '65535']) {
      expect(channelOf({ BATT_RUN_TIME: unknown }).batteryMinutes).toBeNull();
    }
  });

  it('works out what the pack is doing', () => {
    expect(packState({})).toBeNull();
    expect(packState(channelOf({ TX_TYPE: 'UNKN', TX_MUTE_STATUS: 'UNKN' }))).toBe('off');
    expect(packState(channelOf({ TX_MODEL: 'UNKNOWN' }))).toBe('off');
    expect(packState(channelOf({ TX_TYPE: 'ULXD1', TX_MUTE_STATUS: 'UNKN' }))).toBe('on');
    expect(packState(channelOf({ TX_TYPE: 'ULXD8', TX_MUTE_STATUS: 'ON' }))).toBe('muted');
    expect(packState(channelOf({ TX_TYPE: 'ULXD8', TX_MUTE_STATUS: 'OFF' }))).toBe('live');
    // On Axient, ON means the audio is on.
    expect(packState(channelOf({ TX_MODEL: 'AD2', TX_MUTE_MODE_STATUS: 'ON' }))).toBe('live');
    expect(packState(channelOf({ TX_MODEL: 'AD2', TX_MUTE_MODE_STATUS: 'MUTE' }))).toBe('muted');
  });
});

describe('samples', () => {
  const parse = (text: string) => parseSample(text.split(' '));

  it('reads each family', () => {
    expect(parse('AX 058 035')).toEqual({ audioDb: -15, rfDbm: -70, noSignal: false });
    expect(parse('XX 020 000')).toEqual({ audioDb: -50, rfDbm: -108, noSignal: true });
    expect(parse('102 098 086')).toEqual({ audioDb: -18, rfDbm: -34, noSignal: false });
    // Axient's own examples: two antennas, four, and two frequencies.
    expect(parse('005 031 102 102 BB 31 086 31 065')).toMatchObject({ audioDb: -18, rfDbm: -34 });
    expect(parse('005 031 102 102 BBBB 31 083 31 068 31 069 31 072')?.rfDbm).toBe(-37);
    expect(parse('005 031 102 102 XX 31 060 31 060 RB 31 082 31 060')).toEqual({
      audioDb: -18,
      rfDbm: -38,
      noSignal: false,
    });
    expect(parse('005 031 102 102 XX 00 010 00 012')?.noSignal).toBe(true);
  });

  it('refuses what it does not know', () => {
    expect(parse('001 002')).toBeUndefined();
    expect(parse('?? 002 003')).toBeUndefined();
  });

  it('turns signal into bars', () => {
    const bars = (rfDbm: number, noSignal = false) => rfBars({ audioDb: 0, rfDbm, noSignal });
    expect([-100, -90, -83, -77, -70, -20].map((dbm) => bars(dbm))).toEqual([0, 1, 2, 3, 4, 4]);
    expect(bars(-50, true)).toBe(0);
  });
});
