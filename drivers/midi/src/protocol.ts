/**
 * MIDI and RTP-MIDI wire formats, as pure functions so they can be tested against examples.
 *
 * - MIDI messages: encoding the actions of the `midi` capability, and turning complete
 *   incoming messages into `midi` events.
 * - RTP-MIDI (RFC 6295): the MIDI command section of an RTP packet, with delta times and
 *   running status. The recovery journal is ignored: on a LAN, packets are rarely lost, and a
 *   lost note is better than a late one for triggering cues.
 * - AppleMIDI session packets (invitations, clock sync, receiver feedback), as Apple's
 *   Network MIDI and Tobias Erichsen's rtpMIDI for Windows speak them.
 */
import type { MidiEvent } from '@enlighten/core';

// ---------- MIDI messages ----------

const clamp7 = (n: number) => Math.max(0, Math.min(127, Math.round(n)));
/** Channels as people number them (1–16) to the low nibble of a status byte (0–15). */
const chan = (channel: number) => (Math.max(1, Math.min(16, Math.round(channel))) - 1) & 0x0f;

export function noteOn(channel: number, note: number, velocity = 127): number[] {
  return [0x90 | chan(channel), clamp7(note), clamp7(velocity)];
}

export function noteOff(channel: number, note: number, velocity = 0): number[] {
  return [0x80 | chan(channel), clamp7(note), clamp7(velocity)];
}

export function controlChange(channel: number, controller: number, value: number): number[] {
  return [0xb0 | chan(channel), clamp7(controller), clamp7(value)];
}

export function programChange(channel: number, program: number): number[] {
  return [0xc0 | chan(channel), clamp7(program)];
}

/** `value` from -8192 (down) to 8191 (up); sent as a 14-bit number centred on 8192. */
export function pitchBend(channel: number, value: number): number[] {
  const raw = Math.max(0, Math.min(16383, Math.round(value) + 8192));
  return [0xe0 | chan(channel), raw & 0x7f, raw >> 7];
}

/** How many data bytes follow a status byte; undefined for SysEx (variable length). */
export function dataLength(status: number): number | undefined {
  if (status < 0xf0) {
    const kind = status & 0xf0;
    return kind === 0xc0 || kind === 0xd0 ? 1 : 2;
  }
  switch (status) {
    case 0xf0:
      return undefined;
    case 0xf1: // MTC quarter frame
    case 0xf3: // song select
      return 1;
    case 0xf2: // song position
      return 2;
    default:
      return 0; // tune request, end of SysEx, real-time
  }
}

/**
 * Split raw bytes (the `send` action) into complete messages, expanding running status, so
 * each can go out on its own. Incomplete messages and stray data bytes are dropped.
 */
export function splitMessages(bytes: readonly number[]): number[][] {
  const out: number[][] = [];
  let running: number | undefined;
  let i = 0;
  while (i < bytes.length) {
    const byte = bytes[i]!;
    if (byte === 0xf0) {
      const end = bytes.indexOf(0xf7, i + 1);
      if (end === -1) break;
      out.push(bytes.slice(i, end + 1));
      i = end + 1;
      running = undefined;
      continue;
    }
    let status: number;
    if (byte & 0x80) {
      status = byte;
      i++;
      if (status < 0xf0) running = status;
      else if (status < 0xf8) running = undefined;
    } else if (running !== undefined) {
      status = running;
    } else {
      i++;
      continue;
    }
    const need = dataLength(status) ?? 0;
    const message = [status];
    while (message.length <= need && i < bytes.length && (bytes[i]! & 0x80) === 0) {
      message.push(bytes[i++]!);
    }
    if (message.length === need + 1) out.push(message);
  }
  return out;
}

/**
 * Remembers the last value of each continuous control (a controller, pitch bend, pressure) on
 * each channel, so an event can say what it changed from.
 */
export class ValueTracker {
  readonly #values = new Map<string, number>();

  /** Record `value` under `key`, returning the previous value, if any. */
  swap(key: string, value: number): number | undefined {
    const previous = this.#values.get(key);
    this.#values.set(key, value);
    return previous;
  }
}

const withPrevious = (event: MidiEvent, previous: number | undefined): MidiEvent =>
  previous === undefined ? event : { ...event, previous };

/**
 * A complete MIDI message as an event; undefined for messages nobody triggers on (clock,
 * active sensing, MTC, song position and the like) and for malformed ones.
 */
export function toEvent(message: readonly number[], tracker: ValueTracker): MidiEvent | undefined {
  const status = message[0];
  if (status === undefined || status < 0x80) return undefined;
  if (status === 0xf0) {
    return { type: 'sysex', bytes: message.slice(0, 1024) };
  }
  if (status >= 0xf0) {
    switch (status) {
      case 0xfa:
        return { type: 'start' };
      case 0xfb:
        return { type: 'continue' };
      case 0xfc:
        return { type: 'stop' };
      default:
        return undefined;
    }
  }
  const channel = (status & 0x0f) + 1;
  const d1 = message[1] ?? -1;
  const d2 = message[2] ?? -1;
  const need = dataLength(status) ?? 0;
  if (d1 < 0 || d1 > 127 || (need === 2 && (d2 < 0 || d2 > 127))) return undefined;
  switch (status & 0xf0) {
    case 0x90:
      // A note-on with velocity 0 is a note-off, by the MIDI spec.
      return d2 === 0
        ? { type: 'noteOff', channel, note: d1, velocity: 0, value: 0 }
        : { type: 'noteOn', channel, note: d1, velocity: d2, value: d2 };
    case 0x80:
      return { type: 'noteOff', channel, note: d1, velocity: d2, value: d2 };
    case 0xa0:
      return withPrevious(
        { type: 'polyPressure', channel, note: d1, value: d2 },
        tracker.swap(`pp:${channel}:${d1}`, d2),
      );
    case 0xb0:
      return withPrevious(
        { type: 'controlChange', channel, controller: d1, value: d2 },
        tracker.swap(`cc:${channel}:${d1}`, d2),
      );
    case 0xc0:
      return { type: 'programChange', channel, program: d1, value: d1 };
    case 0xd0:
      return withPrevious(
        { type: 'channelPressure', channel, value: d1 },
        tracker.swap(`cp:${channel}`, d1),
      );
    case 0xe0: {
      const value = ((d2 << 7) | d1) - 8192;
      return withPrevious(
        { type: 'pitchBend', channel, value },
        tracker.swap(`pb:${channel}`, value),
      );
    }
    default:
      return undefined;
  }
}

const NAMES: Partial<Record<MidiEvent['type'], string>> = {
  noteOn: 'Note on',
  noteOff: 'Note off',
  controlChange: 'Control change',
  programChange: 'Program change',
  pitchBend: 'Pitch bend',
  channelPressure: 'Channel pressure',
  polyPressure: 'Poly pressure',
  sysex: 'SysEx',
  start: 'Start',
  continue: 'Continue',
  stop: 'Stop',
};

/** A message as a person reads it, e.g. "Note on ch 3 note 19 vel 100". */
export function describeEvent(event: MidiEvent): string {
  const parts = [NAMES[event.type] ?? event.type];
  if (event.channel !== undefined) parts.push(`ch ${event.channel}`);
  if (event.note !== undefined) parts.push(`note ${event.note}`);
  if (event.velocity !== undefined) parts.push(`vel ${event.velocity}`);
  if (event.controller !== undefined) parts.push(`cc ${event.controller}`);
  if (event.program !== undefined) parts.push(`program ${event.program}`);
  else if (
    event.value !== undefined &&
    event.velocity === undefined &&
    event.type !== 'programChange'
  ) {
    parts.push(`value ${event.value}`);
  }
  if (event.bytes) {
    const hex = event.bytes.slice(0, 16).map((b) => b.toString(16).padStart(2, '0'));
    parts.push(hex.join(' ') + (event.bytes.length > 16 ? ' …' : ''));
  }
  return parts.join(' ');
}

// ---------- RTP-MIDI ----------

export const RTP_PAYLOAD_TYPE = 0x61;

export interface RtpMidiPacket {
  sequence: number;
  timestamp: number;
  ssrc: number;
  /** Complete MIDI messages, in order. */
  messages: number[][];
}

/** True if the datagram looks like RTP (version 2) carrying MIDI rather than AppleMIDI. */
export function isRtpMidi(data: Uint8Array): boolean {
  return data.length >= 13 && (data[0]! & 0xc0) === 0x80 && (data[1]! & 0x7f) === RTP_PAYLOAD_TYPE;
}

function writeDelta(out: number[], delta: number): void {
  // Up to four 7-bit groups, most significant first; every group but the last has bit 7 set.
  const groups: number[] = [];
  let v = Math.max(0, Math.min(0x0fffffff, Math.floor(delta)));
  do {
    groups.unshift(v & 0x7f);
    v >>= 7;
  } while (v > 0);
  for (let i = 0; i < groups.length - 1; i++) groups[i]! |= 0x80;
  out.push(...groups);
}

/**
 * An RTP-MIDI packet with these messages: no journal, the first message without a delta time
 * (Z = 0) and a zero delta before each later one, every message with its status byte.
 */
export function encodeRtpMidi(
  sequence: number,
  timestamp: number,
  ssrc: number,
  messages: readonly (readonly number[])[],
): Buffer {
  const list: number[] = [];
  messages.forEach((message, i) => {
    if (i > 0) writeDelta(list, 0);
    list.push(...message);
  });
  if (list.length > 0x0fff) throw new RangeError('Too much MIDI for one packet');
  const header = Buffer.alloc(12);
  header[0] = 0x80;
  header[1] = RTP_PAYLOAD_TYPE;
  header.writeUInt16BE(sequence & 0xffff, 2);
  header.writeUInt32BE(timestamp >>> 0, 4);
  header.writeUInt32BE(ssrc >>> 0, 8);
  const section =
    list.length > 15 ? [0x80 | (list.length >> 8), list.length & 0xff] : [list.length];
  return Buffer.concat([header, Buffer.from(section), Buffer.from(list)]);
}

/**
 * Reads RTP-MIDI command sections. It keeps running status and an unfinished SysEx between
 * packets, since RFC 6295 lets both span them; use one decoder per sender.
 */
export class RtpMidiDecoder {
  #runningStatus: number | undefined;
  #sysex: number[] | undefined;

  decode(data: Uint8Array): RtpMidiPacket | undefined {
    if (!isRtpMidi(data)) return undefined;
    const view = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const csrcCount = data[0]! & 0x0f;
    const sequence = view.readUInt16BE(2);
    const timestamp = view.readUInt32BE(4);
    const ssrc = view.readUInt32BE(8);
    let at = 12 + csrcCount * 4;
    if (at >= data.length) return undefined;

    const flags = data[at]!;
    let length = flags & 0x0f;
    if (flags & 0x80) {
      if (at + 1 >= data.length) return undefined;
      length = ((flags & 0x0f) << 8) | data[at + 1]!;
      at += 2;
    } else {
      at += 1;
    }
    const firstHasDelta = (flags & 0x20) !== 0;
    const phantom = (flags & 0x10) !== 0;
    if (!phantom) this.#runningStatus = undefined;
    const end = Math.min(data.length, at + length);
    const messages: number[][] = [];

    let first = true;
    while (at < end) {
      if (!first || firstHasDelta) {
        // Delta time: 1–4 bytes, bit 7 set on all but the last.
        for (let n = 0; n < 4 && at < end; n++) {
          if ((data[at++]! & 0x80) === 0) break;
        }
        if (at >= end) break;
      }
      first = false;
      at = this.#readCommand(data, at, end, messages);
    }
    return { sequence, timestamp, ssrc, messages };
  }

  /** Read one command starting at `at`; returns where the next one starts. */
  #readCommand(data: Uint8Array, at: number, end: number, out: number[][]): number {
    const byte = data[at]!;

    // SysEx, possibly in segments: F0…F7 whole, F0…F0 first, F7…F0 middle, F7…F7 last.
    if (byte === 0xf0 || (byte === 0xf7 && this.#sysex !== undefined)) {
      const start = byte === 0xf0;
      let i = at + 1;
      while (i < end && data[i] !== 0xf7 && data[i] !== 0xf0) i++;
      const body = Array.from(data.subarray(at + 1, i));
      const terminator = i < end ? data[i] : undefined;
      if (start) this.#sysex = [0xf0];
      this.#sysex!.push(...body);
      if (terminator === 0xf7) {
        out.push([...this.#sysex!, 0xf7]);
        this.#sysex = undefined;
      } else if (terminator === undefined) {
        this.#sysex = undefined; // truncated: drop it
      }
      return Math.min(end, i + 1);
    }
    if (byte === 0xf7) return at + 1; // a stray end-of-SysEx

    let status: number;
    let i = at;
    if (byte & 0x80) {
      status = byte;
      i++;
      // Channel messages set running status; system common clears it; real-time leaves it.
      if (status < 0xf0) this.#runningStatus = status;
      else if (status < 0xf8) this.#runningStatus = undefined;
    } else if (this.#runningStatus !== undefined) {
      status = this.#runningStatus;
    } else {
      return at + 1; // data byte without a status: skip it
    }
    const need = dataLength(status) ?? 0;
    const message = [status];
    for (let n = 0; n < need && i < end && (data[i]! & 0x80) === 0; n++) message.push(data[i++]!);
    if (message.length === need + 1) out.push(message);
    return i;
  }
}

// ---------- AppleMIDI session packets ----------

export type ExchangeCommand = 'IN' | 'OK' | 'NO' | 'BY';

export interface ExchangePacket {
  command: ExchangeCommand;
  version: number;
  token: number;
  ssrc: number;
  name?: string;
}

export interface SyncPacket {
  command: 'CK';
  ssrc: number;
  count: number;
  /** Timestamps in 100 µs units. */
  timestamps: [bigint, bigint, bigint];
}

export interface FeedbackPacket {
  command: 'RS';
  ssrc: number;
  sequence: number;
}

export type SessionPacket = ExchangePacket | SyncPacket | FeedbackPacket;

export const APPLEMIDI_VERSION = 2;

function signature(command: string): Buffer {
  return Buffer.from([0xff, 0xff, command.charCodeAt(0), command.charCodeAt(1)]);
}

export function encodeExchange(packet: ExchangePacket): Buffer {
  const body = Buffer.alloc(12);
  body.writeUInt32BE(packet.version >>> 0, 0);
  body.writeUInt32BE(packet.token >>> 0, 4);
  body.writeUInt32BE(packet.ssrc >>> 0, 8);
  const name =
    packet.name !== undefined
      ? Buffer.concat([Buffer.from(packet.name, 'utf8'), Buffer.from([0])])
      : Buffer.alloc(0);
  return Buffer.concat([signature(packet.command), body, name]);
}

export function encodeSync(packet: Omit<SyncPacket, 'command'>): Buffer {
  const body = Buffer.alloc(32);
  body.writeUInt32BE(packet.ssrc >>> 0, 0);
  body[4] = packet.count;
  packet.timestamps.forEach((t, i) => body.writeBigUInt64BE(BigInt.asUintN(64, t), 8 + i * 8));
  return Buffer.concat([signature('CK'), body]);
}

export function encodeFeedback(packet: Omit<FeedbackPacket, 'command'>): Buffer {
  const body = Buffer.alloc(8);
  body.writeUInt32BE(packet.ssrc >>> 0, 0);
  body.writeUInt16BE(packet.sequence & 0xffff, 4);
  return Buffer.concat([signature('RS'), body]);
}

/** An AppleMIDI session packet, or undefined for anything else (such as RTP-MIDI data). */
export function decodeSession(data: Uint8Array): SessionPacket | undefined {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xff) return undefined;
  const view = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const command = String.fromCharCode(data[2]!, data[3]!);
  switch (command) {
    case 'IN':
    case 'OK':
    case 'NO':
    case 'BY': {
      if (data.length < 16) return undefined;
      const packet: ExchangePacket = {
        command,
        version: view.readUInt32BE(4),
        token: view.readUInt32BE(8),
        ssrc: view.readUInt32BE(12),
      };
      if (data.length > 16) {
        const nul = view.indexOf(0, 16);
        packet.name = view.toString('utf8', 16, nul === -1 ? data.length : nul);
      }
      return packet;
    }
    case 'CK':
      if (data.length < 36) return undefined;
      return {
        command,
        ssrc: view.readUInt32BE(4),
        count: data[8]!,
        timestamps: [view.readBigUInt64BE(12), view.readBigUInt64BE(20), view.readBigUInt64BE(28)],
      };
    case 'RS':
      if (data.length < 10) return undefined;
      return { command, ssrc: view.readUInt32BE(4), sequence: view.readUInt16BE(8) };
    default:
      return undefined;
  }
}
