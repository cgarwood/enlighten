import { describe, expect, it } from 'vitest';
import {
  controlChange,
  decodeSession,
  describeEvent,
  encodeExchange,
  encodeFeedback,
  encodeRtpMidi,
  encodeSync,
  noteOff,
  noteOn,
  pitchBend,
  programChange,
  RtpMidiDecoder,
  splitMessages,
  toEvent,
  ValueTracker,
} from './protocol.ts';

/** An RTP-MIDI packet with a hand-written command section, as RFC 6295 lays it out. */
function rtp(section: number[], sequence = 1): Buffer {
  const header = Buffer.from([0x80, 0x61, 0, sequence, 0, 0, 0, 0, 0x12, 0x34, 0x56, 0x78]);
  return Buffer.concat([header, Buffer.from(section)]);
}

describe('encoding messages', () => {
  it('numbers channels 1–16 on the wire as 0–15', () => {
    expect(noteOn(1, 60)).toEqual([0x90, 60, 127]);
    expect(noteOn(16, 60, 64)).toEqual([0x9f, 60, 64]);
    expect(noteOff(3, 19)).toEqual([0x82, 19, 0]);
    expect(controlChange(2, 7, 100)).toEqual([0xb1, 7, 100]);
    expect(programChange(1, 5)).toEqual([0xc0, 5]);
  });

  it('centres pitch bend on 8192, low 7 bits first', () => {
    expect(pitchBend(1, 0)).toEqual([0xe0, 0x00, 0x40]);
    expect(pitchBend(1, -8192)).toEqual([0xe0, 0x00, 0x00]);
    expect(pitchBend(1, 8191)).toEqual([0xe0, 0x7f, 0x7f]);
  });

  it('splits raw bytes into messages, expanding running status', () => {
    expect(splitMessages([0x90, 60, 100, 62, 100, 0xc0, 3])).toEqual([
      [0x90, 60, 100],
      [0x90, 62, 100],
      [0xc0, 3],
    ]);
    expect(splitMessages([0xf0, 0x7e, 0x01, 0xf7, 0xb0, 7])).toEqual([[0xf0, 0x7e, 0x01, 0xf7]]);
    expect(splitMessages([60, 100])).toEqual([]);
  });
});

describe('incoming messages as events', () => {
  it('reads notes, treating note-on at velocity 0 as note-off', () => {
    const t = new ValueTracker();
    expect(toEvent([0x92, 19, 100], t)).toEqual({
      type: 'noteOn',
      channel: 3,
      note: 19,
      velocity: 100,
      value: 100,
    });
    expect(toEvent([0x92, 19, 0], t)).toMatchObject({ type: 'noteOff', note: 19, value: 0 });
    expect(toEvent([0x82, 19, 64], t)).toMatchObject({ type: 'noteOff', velocity: 64 });
  });

  it('remembers the previous value of each controller per channel', () => {
    const t = new ValueTracker();
    expect(toEvent([0xb0, 7, 10], t)).toEqual({
      type: 'controlChange',
      channel: 1,
      controller: 7,
      value: 10,
    });
    expect(toEvent([0xb0, 7, 90], t)).toMatchObject({ value: 90, previous: 10 });
    expect(toEvent([0xb1, 7, 5], t)).not.toHaveProperty('previous');
    expect(toEvent([0xb0, 8, 5], t)).not.toHaveProperty('previous');
  });

  it('reads pitch bend as -8192..8191 and program, pressure, transport', () => {
    const t = new ValueTracker();
    expect(toEvent([0xe0, 0x00, 0x40], t)).toMatchObject({ type: 'pitchBend', value: 0 });
    expect(toEvent([0xe0, 0x7f, 0x7f], t)).toMatchObject({ value: 8191, previous: 0 });
    expect(toEvent([0xc4, 12], t)).toEqual({
      type: 'programChange',
      channel: 5,
      program: 12,
      value: 12,
    });
    expect(toEvent([0xd0, 50], t)).toMatchObject({ type: 'channelPressure', value: 50 });
    expect(toEvent([0xfa], t)).toEqual({ type: 'start' });
    expect(toEvent([0xfc], t)).toEqual({ type: 'stop' });
  });

  it('ignores clock, active sensing and malformed messages', () => {
    const t = new ValueTracker();
    expect(toEvent([0xf8], t)).toBeUndefined();
    expect(toEvent([0xfe], t)).toBeUndefined();
    expect(toEvent([0x90, 60], t)).toBeUndefined();
    expect(toEvent([60, 100], t)).toBeUndefined();
  });

  it('describes events for people', () => {
    const t = new ValueTracker();
    expect(describeEvent(toEvent([0x92, 19, 100], t)!)).toBe('Note on ch 3 note 19 vel 100');
    expect(describeEvent(toEvent([0xb0, 7, 64], t)!)).toBe('Control change ch 1 cc 7 value 64');
    expect(describeEvent(toEvent([0xc0, 4], t)!)).toBe('Program change ch 1 program 4');
  });
});

describe('RTP-MIDI command section', () => {
  it('round-trips what we encode', () => {
    const packet = encodeRtpMidi(7, 1234, 0xabcdef01, [
      [0x90, 60, 127],
      [0xb0, 7, 100],
    ]);
    expect(packet[12]).toBe(7); // short header: 3 + 1 delta + 3 bytes
    const decoded = new RtpMidiDecoder().decode(packet)!;
    expect(decoded).toMatchObject({ sequence: 7, timestamp: 1234, ssrc: 0xabcdef01 });
    expect(decoded.messages).toEqual([
      [0x90, 60, 127],
      [0xb0, 7, 100],
    ]);
  });

  it('uses the long header past 15 bytes', () => {
    const messages = Array.from({ length: 6 }, (_, i) => [0x90, i, 100]);
    const packet = encodeRtpMidi(1, 0, 1, messages);
    expect(packet[12]! & 0x80).toBe(0x80);
    expect(((packet[12]! & 0x0f) << 8) | packet[13]!).toBe(6 * 3 + 5);
    expect(new RtpMidiDecoder().decode(packet)!.messages).toEqual(messages);
  });

  it('reads running status, multi-byte deltas and a leading delta (Z flag)', () => {
    // Z set: delta 0x81 0x00 (128), note on; delta 0, running-status note; delta, CC.
    const section = [0x20 | 12, 0x81, 0x00, 0x90, 60, 100, 0x00, 62, 90, 0x05, 0xb0, 7, 1];
    expect(section.length - 1).toBe(12);
    expect(new RtpMidiDecoder().decode(rtp(section))!.messages).toEqual([
      [0x90, 60, 100],
      [0x90, 62, 90],
      [0xb0, 7, 1],
    ]);
  });

  it('lets real-time bytes sit inside running status', () => {
    const section = [8, 0x90, 60, 100, 0x00, 0xfa, 0x00, 61, 101];
    expect(new RtpMidiDecoder().decode(rtp(section))!.messages).toEqual([
      [0x90, 60, 100],
      [0xfa],
      [0x90, 61, 101],
    ]);
  });

  it('joins SysEx sent in segments across packets', () => {
    const decoder = new RtpMidiDecoder();
    expect(decoder.decode(rtp([4, 0xf0, 0x7e, 0x7f, 0xf0], 1))!.messages).toEqual([]);
    expect(decoder.decode(rtp([4, 0xf7, 0x06, 0x01, 0xf7], 2))!.messages).toEqual([
      [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7],
    ]);
  });

  it('ignores the journal and anything that is not RTP-MIDI', () => {
    // J flag set with junk after the command list.
    const packet = rtp([0x40 | 3, 0x90, 60, 100, 0x99, 0x99, 0x99]);
    expect(new RtpMidiDecoder().decode(packet)!.messages).toEqual([[0x90, 60, 100]]);
    expect(new RtpMidiDecoder().decode(Buffer.from([0xff, 0xff, 0x49, 0x4e]))).toBeUndefined();
  });
});

describe('AppleMIDI session packets', () => {
  it('round-trips invitations with a name', () => {
    const packet = encodeExchange({ command: 'IN', version: 2, token: 99, ssrc: 5, name: 'Mac' });
    expect([...packet.subarray(0, 4)]).toEqual([0xff, 0xff, 0x49, 0x4e]);
    expect(packet.at(-1)).toBe(0);
    expect(decodeSession(packet)).toEqual({
      command: 'IN',
      version: 2,
      token: 99,
      ssrc: 5,
      name: 'Mac',
    });
  });

  it('round-trips clock sync and receiver feedback', () => {
    const ck = encodeSync({ ssrc: 1, count: 1, timestamps: [10n, 20n, 0n] });
    expect(ck.length).toBe(36);
    expect(decodeSession(ck)).toEqual({
      command: 'CK',
      ssrc: 1,
      count: 1,
      timestamps: [10n, 20n, 0n],
    });
    expect(decodeSession(encodeFeedback({ ssrc: 1, sequence: 300 }))).toEqual({
      command: 'RS',
      ssrc: 1,
      sequence: 300,
    });
  });
});
