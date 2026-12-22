import { describe, expect, it } from 'vitest';
import {
  DliveDecoder,
  MidiParser,
  addressOf,
  dbToFader,
  faderMessage,
  faderToDb,
  getFaderMessage,
  getMuteMessage,
  getNameMessage,
  muteMessage,
  parseNumberList,
  parseSceneList,
  sceneRecallMessage,
  type DliveEvent,
} from './protocol.ts';

const hex = (b: Buffer) => b.toString('hex');
const bytes = (text: string) => Buffer.from(text.replace(/[\s,]/g, ''), 'hex');

function decodeAll(stream: string, base = 11): DliveEvent[] {
  const parser = new MidiParser();
  const decoder = new DliveDecoder(base);
  return parser.push(bytes(stream)).flatMap((m) => decoder.decode(m) ?? []);
}

describe('addressing', () => {
  it('offsets the MIDI channel by channel type, as the channel selection table shows', () => {
    // Base channel 12 (N = 0B): inputs on 0B, DCAs and mute groups on N+4 = 0F.
    expect(addressOf('input', 1, 11)).toEqual({ midi: 11, note: 0x00 });
    expect(addressOf('input', 128, 11)).toEqual({ midi: 11, note: 0x7f });
    expect(addressOf('main', 1, 11)).toEqual({ midi: 15, note: 0x30 });
    expect(addressOf('dca', 24, 11)).toEqual({ midi: 15, note: 0x4d });
    expect(addressOf('mute-group', 8, 11)).toEqual({ midi: 15, note: 0x55 });
  });

  it('refuses channels and base channels out of range', () => {
    expect(() => addressOf('dca', 25, 0)).toThrow(/1-24/);
    expect(() => addressOf('input', 1, 12)).toThrow(/1-12/);
  });
});

describe('messages sent', () => {
  const ip1 = addressOf('input', 1, 11);

  it('mutes with Note On 7F then velocity 0, unmutes with 3F', () => {
    expect(hex(muteMessage(ip1, true))).toBe('9b007f9b0000');
    expect(hex(muteMessage(ip1, false))).toBe('9b003f9b0000');
  });

  it('sets a fader with NRPN parameter 17', () => {
    expect(hex(faderMessage(addressOf('input', 3, 11), 0x6b))).toBe('bb6302bb6217bb066b');
  });

  it('queries with the documented SysEx', () => {
    expect(hex(getFaderMessage(ip1))).toBe('f000001a501001000b050b1700f7');
    expect(hex(getMuteMessage(ip1))).toBe('f000001a501001000b050900f7');
    expect(hex(getNameMessage(ip1))).toBe('f000001a501001000b0100f7');
  });

  it('recalls a scene with bank select and program change, 128 scenes per bank', () => {
    expect(hex(sceneRecallMessage(1, 11))).toBe('bb0000cb00');
    expect(hex(sceneRecallMessage(128, 11))).toBe('bb0000cb7f');
    expect(hex(sceneRecallMessage(129, 11))).toBe('bb0001cb00');
    expect(hex(sceneRecallMessage(500, 11))).toBe('bb0003cb73');
    expect(() => sceneRecallMessage(501, 11)).toThrow();
  });
});

describe('fader law', () => {
  it('matches the reference table', () => {
    // The table's decimal column. Its hex for +5 dB says 74 (116), a typo against its own
    // decimal 117 and the 2-steps-per-dB pattern of every other row.
    const table: [number, number][] = [
      [10, 0x7f],
      [5, 117],
      [0, 0x6b],
      [-5, 0x61],
      [-10, 0x57],
      [-20, 0x43],
      [-40, 0x1b],
      [-45, 0x11],
    ];
    for (const [db, lv] of table) {
      expect(dbToFader(db)).toBe(lv);
      expect(faderToDb(lv)).toBe(db);
    }
    expect(faderToDb(0)).toBe(-Infinity);
    expect(dbToFader(-200)).toBe(0);
  });

  it('is monotonic across the whole range', () => {
    for (let lv = 1; lv <= 127; lv++) expect(faderToDb(lv)).toBeGreaterThan(faderToDb(lv - 1));
  });
});

describe('MIDI parsing and decoding', () => {
  it('expands running status, as in the document’s mute example', () => {
    // Mute on for inputs 1, 2 and 3 on MIDI channel 12, with running status.
    expect(decodeAll('9B 00 7F 01 7F 02 7F')).toEqual([
      { type: 'mute', address: { midi: 11, note: 0 }, muted: true },
      { type: 'mute', address: { midi: 11, note: 1 }, muted: true },
      { type: 'mute', address: { midi: 11, note: 2 }, muted: true },
    ]);
  });

  it('reads velocity 01-3F as unmuted and ignores velocity 0 and Note Off', () => {
    expect(decodeAll('9B 04 01 9B 04 00 8B 04 40')).toEqual([
      { type: 'mute', address: { midi: 11, note: 4 }, muted: false },
    ]);
  });

  it('assembles an NRPN fader message, with or without running status, split anywhere', () => {
    const parser = new MidiParser();
    const decoder = new DliveDecoder(11);
    const events = [...bytes('BB 63 02 62'), ...bytes('17 06 6B BF 63 36 BF 62 17 BF 06 7F')]
      .map((b) => parser.push(Uint8Array.of(b)))
      .flat()
      .flatMap((m) => decoder.decode(m) ?? []);
    expect(events).toEqual([
      { type: 'fader', address: { midi: 11, note: 2 }, value: 0x6b },
      { type: 'fader', address: { midi: 15, note: 0x36 }, value: 0x7f },
    ]);
  });

  it('ignores NRPN parameters other than the fader', () => {
    expect(decodeAll('BB 63 02 62 18 06 7F')).toEqual([]);
  });

  it('decodes a scene recall in any bank, on the base channel only', () => {
    expect(decodeAll('BB 00 01 CB 05')).toEqual([{ type: 'scene', scene: 134 }]);
    expect(decodeAll('BA 00 00 CA 05')).toEqual([]);
  });

  it('strips the nulls a real MixRack pads names with', () => {
    expect(decodeAll('F0 00 00 1A 50 10 01 00 0B 02 00 4B 69 63 6B 00 00 00 00 F7')).toMatchObject([
      { type: 'name', name: 'Kick' },
    ]);
    // An unnamed channel is empty, so the driver falls back to "Input 1".
    expect(decodeAll('F0 00 00 1A 50 10 01 00 0B 02 00 00 00 00 00 00 00 00 00 F7')).toMatchObject([
      { type: 'name', name: '' },
    ]);
  });

  it('decodes a channel name reply', () => {
    const name = Buffer.from('Pastor', 'ascii').toString('hex');
    expect(decodeAll(`F0 00 00 1A 50 10 01 00 0B 02 03 ${name} F7`)).toEqual([
      { type: 'name', address: { midi: 11, note: 3 }, name: 'Pastor' },
    ]);
  });

  it('skips real-time bytes and SysEx from other manufacturers', () => {
    expect(decodeAll('F8 9B F8 00 7F F0 7E 01 02 F7 FE')).toEqual([
      { type: 'mute', address: { midi: 11, note: 0 }, muted: true },
    ]);
  });
});

describe('config lists', () => {
  it('parses numbers and ranges', () => {
    expect(parseNumberList('1-3, 8,3 , ', 128, 'Inputs')).toEqual([1, 2, 3, 8]);
    expect(parseNumberList('', 24, 'DCAs')).toEqual([]);
    expect(() => parseNumberList('0-2', 24, 'DCAs')).toThrow(/DCAs: "0-2" must be within 1-24/);
    expect(() => parseNumberList('a', 24, 'DCAs')).toThrow(/not a number/);
  });

  it('parses scenes with optional names', () => {
    expect(parseSceneList('12=Walk-in; 1 = Service default;20')).toEqual([
      { scene: 1, label: 'Service default' },
      { scene: 12, label: 'Walk-in' },
      { scene: 20 },
    ]);
    expect(() => parseSceneList('600=Nope')).toThrow(/1-500/);
  });
});
