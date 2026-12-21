import { describe, expect, it } from 'vitest';
import {
  decodeArtDmx,
  encodeArtDmx,
  encodeArtPollReply,
  isArtPoll,
  opcodeOf,
  pollReplyGroups,
  POLL_REPLY_LENGTH,
  splitPortAddress,
} from './protocol.ts';

const ID = [0x41, 0x72, 0x74, 0x2d, 0x4e, 0x65, 0x74, 0x00]; // "Art-Net\0"

describe('ArtDmx', () => {
  it('lays out the header as the spec says', () => {
    const packet = encodeArtDmx({
      sequence: 7,
      physical: 0,
      universe: 0x0123, // net 1, subnet 2, universe 3
      data: Uint8Array.from([10, 20, 30, 40]),
    });
    expect([...packet]).toEqual([
      ...ID,
      0x00,
      0x50, // OpCode 0x5000, little endian
      0x00,
      0x0e, // ProtVer 14, big endian
      0x07, // Sequence
      0x00, // Physical
      0x23, // SubUni
      0x01, // Net
      0x00,
      0x04, // Length, big endian
      10,
      20,
      30,
      40,
    ]);
  });

  it('pads data to an even length of at least 2', () => {
    expect(
      encodeArtDmx({ sequence: 1, physical: 0, universe: 0, data: Uint8Array.of(9) }).length,
    ).toBe(20);
    const odd = encodeArtDmx({ sequence: 1, physical: 0, universe: 0, data: new Uint8Array(3) });
    expect(odd.readUInt16BE(16)).toBe(4);
    const full = encodeArtDmx({ sequence: 1, physical: 0, universe: 0, data: new Uint8Array(512) });
    expect(full.length).toBe(530);
  });

  it('decodes what it encodes, including 15-bit universes', () => {
    const data = Uint8Array.from({ length: 512 }, (_, i) => i % 256);
    const decoded = decodeArtDmx(
      encodeArtDmx({ sequence: 200, physical: 1, universe: 32767, data }),
    );
    expect(decoded).toEqual({ sequence: 200, physical: 1, universe: 32767, data });
  });

  it('rejects packets that are not ArtDmx or are truncated', () => {
    expect(decodeArtDmx(Buffer.from('hello world, not art-net'))).toBeUndefined();
    const packet = encodeArtDmx({ sequence: 1, physical: 0, universe: 0, data: new Uint8Array(8) });
    expect(decodeArtDmx(packet.subarray(0, 18))).toBeUndefined();
    // A length longer than the packet is cut to what arrived.
    expect(decodeArtDmx(packet.subarray(0, 22))?.data.length).toBe(4);
  });
});

describe('ArtPoll and ArtPollReply', () => {
  it('recognises ArtPoll', () => {
    const poll = Buffer.from([...ID, 0x00, 0x20, 0x00, 0x0e, 0x02, 0x00]);
    expect(opcodeOf(poll)).toBe(0x2000);
    expect(isArtPoll(poll)).toBe(true);
    expect(isArtPoll(poll.subarray(0, 10))).toBe(false);
  });

  it('lays out a 239-byte Art-Net 4 reply', () => {
    const reply = encodeArtPollReply({
      ip: '10.1.2.3',
      shortName: 'Enlighten',
      longName: 'Enlighten (Enlighten Art-Net)',
      net: 1,
      sub: 2,
      outputs: [3, 4],
      bindIndex: 1,
      active: [true, false],
    });
    expect(reply.length).toBe(POLL_REPLY_LENGTH);
    expect([...reply.subarray(0, 8)]).toEqual(ID);
    expect([...reply.subarray(8, 10)]).toEqual([0x00, 0x21]); // OpCode 0x2100
    expect([...reply.subarray(10, 14)]).toEqual([10, 1, 2, 3]); // IP
    expect([...reply.subarray(14, 16)]).toEqual([0x36, 0x19]); // Port 6454, little endian
    expect(reply[18]).toBe(1); // NetSwitch
    expect(reply[19]).toBe(2); // SubSwitch
    expect(reply.toString('latin1', 26, 35)).toBe('Enlighten');
    expect(reply[26 + 17]).toBe(0); // short name is null-terminated within 18 bytes
    expect(reply.toString('latin1', 44, 73)).toBe('Enlighten (Enlighten Art-Net)');
    expect([...reply.subarray(172, 174)]).toEqual([0, 2]); // NumPorts, big endian
    expect([...reply.subarray(174, 178)]).toEqual([0x80, 0x80, 0, 0]); // PortTypes: output DMX
    expect([...reply.subarray(182, 186)]).toEqual([0x80, 0, 0, 0]); // GoodOutputA
    expect([...reply.subarray(190, 194)]).toEqual([3, 4, 0, 0]); // SwOut
    expect([...reply.subarray(207, 211)]).toEqual([10, 1, 2, 3]); // BindIp
    expect(reply[211]).toBe(1); // BindIndex
    expect(reply[212]! & 0x08).toBe(0x08); // Status2: 15-bit port address
  });

  it('truncates long names to leave a terminating null', () => {
    const reply = encodeArtPollReply({
      ip: '1.2.3.4',
      shortName: 'x'.repeat(40),
      longName: 'y'.repeat(100),
      net: 0,
      sub: 0,
      outputs: [],
      bindIndex: 1,
    });
    expect(reply[26 + 16]).toBe(0x78);
    expect(reply[26 + 17]).toBe(0);
    expect(reply[44 + 63]).toBe(0);
  });

  it('groups universes by net and subnet, four ports per reply', () => {
    expect(splitPortAddress(0x0123)).toEqual({ net: 1, sub: 2, uni: 3 });
    const groups = pollReplyGroups([0, 1, 2, 3, 4, 16, 0x123]);
    expect(groups).toEqual([
      { net: 0, sub: 0, outputs: [0, 1, 2, 3], universes: [0, 1, 2, 3] },
      { net: 0, sub: 0, outputs: [4], universes: [4] },
      { net: 0, sub: 1, outputs: [0], universes: [16] },
      { net: 1, sub: 2, outputs: [3], universes: [0x123] },
    ]);
  });
});
