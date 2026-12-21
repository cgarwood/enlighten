/**
 * Art-Net 4 packets: encoding and decoding, with no I/O.
 *
 * Only the three packets a simple node needs: ArtDmx (DMX data, both ways), ArtPoll (a
 * controller looking for nodes) and ArtPollReply (our answer). Multi-byte fields are little
 * endian except ProtVer and ArtDmx's Length, which the spec makes big endian.
 */

export const ARTNET_PORT = 6454;
export const PROTOCOL_VERSION = 14;

export const OP_POLL = 0x2000;
export const OP_POLL_REPLY = 0x2100;
export const OP_DMX = 0x5000;

const ID = Buffer.from('Art-Net\0', 'latin1');
/** The size of an Art-Net 4 ArtPollReply. */
export const POLL_REPLY_LENGTH = 239;

/** The opcode of an Art-Net packet, or undefined if it isn't one. */
export function opcodeOf(packet: Buffer): number | undefined {
  if (packet.length < 10 || !packet.subarray(0, 8).equals(ID)) return undefined;
  return packet.readUInt16LE(8);
}

/** Net (7 bits), subnet (4 bits) and universe (4 bits) of a 15-bit port address. */
export function splitPortAddress(portAddress: number): { net: number; sub: number; uni: number } {
  return {
    net: (portAddress >> 8) & 0x7f,
    sub: (portAddress >> 4) & 0x0f,
    uni: portAddress & 0x0f,
  };
}

export interface ArtDmx {
  sequence: number;
  physical: number;
  /** The 15-bit port address. */
  universe: number;
  /** Channel 1 is `data[0]`. */
  data: Uint8Array;
}

/** Encode an ArtDmx packet. The data is padded to an even length of 2 to 512 bytes. */
export function encodeArtDmx(dmx: ArtDmx): Buffer {
  let length = Math.min(512, Math.max(2, dmx.data.length));
  if (length % 2 === 1) length++;
  const packet = Buffer.alloc(18 + length);
  ID.copy(packet, 0);
  packet.writeUInt16LE(OP_DMX, 8);
  packet.writeUInt16BE(PROTOCOL_VERSION, 10);
  packet[12] = dmx.sequence & 0xff;
  packet[13] = dmx.physical & 0xff;
  packet[14] = dmx.universe & 0xff; // SubUni: subnet and universe
  packet[15] = (dmx.universe >> 8) & 0x7f; // Net
  packet.writeUInt16BE(length, 16);
  packet.set(dmx.data.subarray(0, length), 18);
  return packet;
}

export function decodeArtDmx(packet: Buffer): ArtDmx | undefined {
  if (opcodeOf(packet) !== OP_DMX || packet.length < 20) return undefined;
  const length = Math.min(packet.readUInt16BE(16), 512, packet.length - 18);
  if (length < 1) return undefined;
  return {
    sequence: packet[12]!,
    physical: packet[13]!,
    universe: ((packet[15]! & 0x7f) << 8) | packet[14]!,
    data: new Uint8Array(packet.subarray(18, 18 + length)),
  };
}

export function isArtPoll(packet: Buffer): boolean {
  return opcodeOf(packet) === OP_POLL && packet.length >= 12;
}

export interface PollReply {
  /** Our IPv4 address, dotted. */
  ip: string;
  shortName: string;
  longName: string;
  report?: string;
  /** Net and subnet shared by every port in this reply. */
  net: number;
  sub: number;
  /** The low nibble (universe) of each output port, at most 4. */
  outputs: number[];
  /** 1-based index of this reply when a node needs several. */
  bindIndex: number;
  /** Which outputs are receiving data right now. */
  active?: boolean[];
}

function writeText(packet: Buffer, offset: number, size: number, text: string): void {
  // Null-terminated, so at most size - 1 characters.
  packet.write(text.slice(0, size - 1), offset, size - 1, 'latin1');
}

/** Encode an Art-Net 4 ArtPollReply announcing DMX output ports (data from the network). */
export function encodeArtPollReply(reply: PollReply): Buffer {
  const packet = Buffer.alloc(POLL_REPLY_LENGTH);
  ID.copy(packet, 0);
  packet.writeUInt16LE(OP_POLL_REPLY, 8);
  const ip = reply.ip.split('.').map((n) => Number(n) & 0xff);
  for (let i = 0; i < 4; i++) packet[10 + i] = ip[i] ?? 0;
  packet.writeUInt16LE(ARTNET_PORT, 14);
  packet[16] = 0; // VersInfoH
  packet[17] = 1; // VersInfoL
  packet[18] = reply.net & 0x7f; // NetSwitch
  packet[19] = reply.sub & 0x0f; // SubSwitch
  // OEM 0x00ff: "unknown"; ESTA 0: none.
  packet[20] = 0x00;
  packet[21] = 0xff;
  packet[23] = 0xd0; // Status1: indicators normal, port address set by network/front panel
  writeText(packet, 26, 18, reply.shortName);
  writeText(packet, 44, 64, reply.longName);
  writeText(packet, 108, 64, reply.report ?? '#0001 [0000] Enlighten OK');
  const outputs = reply.outputs.slice(0, 4);
  packet.writeUInt16BE(outputs.length, 172); // NumPorts
  outputs.forEach((uni, i) => {
    packet[174 + i] = 0x80; // PortTypes: can output DMX512 from the network
    packet[182 + i] = reply.active?.[i] ? 0x80 : 0x00; // GoodOutputA: data being output
    packet[190 + i] = uni & 0x0f; // SwOut
  });
  packet[200] = 0x00; // Style: StNode
  for (let i = 0; i < 4; i++) packet[207 + i] = ip[i] ?? 0; // BindIp
  packet[211] = reply.bindIndex & 0xff;
  packet[212] = 0x08; // Status2: 15-bit port addresses
  return packet;
}

/**
 * Group port addresses into ArtPollReplies: a reply carries up to 4 ports that share a net and
 * subnet, so a node with more needs several (told apart by BindIndex).
 */
export function pollReplyGroups(
  portAddresses: Iterable<number>,
): { net: number; sub: number; outputs: number[]; universes: number[] }[] {
  const byNetSub = new Map<number, number[]>();
  for (const address of [...new Set(portAddresses)].sort((a, b) => a - b)) {
    const key = address >> 4;
    let list = byNetSub.get(key);
    if (!list) byNetSub.set(key, (list = []));
    list.push(address);
  }
  const groups: { net: number; sub: number; outputs: number[]; universes: number[] }[] = [];
  for (const [key, addresses] of byNetSub) {
    for (let i = 0; i < addresses.length; i += 4) {
      const universes = addresses.slice(i, i + 4);
      groups.push({
        net: (key >> 4) & 0x7f,
        sub: key & 0x0f,
        outputs: universes.map((u) => u & 0x0f),
        universes,
      });
    }
  }
  return groups;
}
