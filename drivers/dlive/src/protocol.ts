/**
 * Allen & Heath dLive MIDI over TCP/IP, as documented in "dLive MIDI Over TCP/IP Protocol,
 * Firmware V1.9" (allen-heath.com, May 2023). All numbers below are from that document.
 *
 * What the document specifies, and this module relies on:
 * - Plain TCP on port 51325 (TLS on 51327, not implemented here) to any network port on the
 *   Surface or the MixRack. The bytes are an ordinary MIDI stream.
 * - The dLive uses running status, so a message may arrive without its status byte.
 * - A base MIDI channel N (1 to 12, set in Utility / Control / MIDI on the desk) selects the
 *   audio channel type by offset: inputs on N, groups N+1, auxes N+2, matrices N+3, and FX,
 *   mains, DCAs and mute groups on N+4. The note number picks the channel within the type.
 * - Mute: Note On with velocity 7F (on) or 3F (off), then Note On with velocity 0. Received:
 *   velocity 01-3F is off, 40-7F is on, velocity 0 and Note Off are ignored.
 * - Fader: NRPN, Bn 63 CH, Bn 62 17, Bn 06 LV, LV 00 (-inf) to 7F (+10 dB).
 * - Queries are SysEx: header F0 00 00 1A 50 10 01 00, then 0N 05 0B 17 CH F7 (fader),
 *   0N 05 09 CH F7 (mute), 0N 01 CH F7 (name). The unit answers with the ordinary fader or
 *   mute message, or 0N 02 CH <ASCII name> F7.
 * - Scene recall: Bn 00 <bank 0-3>, Cn <scene within bank> on the base channel; 500 scenes in
 *   banks of 128. The unit sends the same message when a scene is recalled on its screen.
 *
 * Not in the document, from users on the Allen & Heath forum (unverified):
 * - The MixRack does not echo a change back on the connection that made it, but does send it
 *   to other connections (forum thread 11971, March 2022). So the driver reads back after
 *   every change instead of waiting for an echo.
 * - Whether the MixRack sends changes made on the Surface unprompted. The driver polls in case
 *   it doesn't.
 *
 * TODO: The fader law between -inf and -45 dB. The document's table gives 2 steps per dB from
 * -45 dB (17) to +10 dB (127) and a formula, LV = (dB + 54) / 64 × 127, that floors to the same
 * table values. Below 17 the formula is used; verify on hardware.
 * TODO: Whether SysEx header version bytes (01 00) change in V2 firmware.
 */

export const DEFAULT_PORT = 51325;

const SYSEX_HEADER = [0xf0, 0x00, 0x00, 0x1a, 0x50, 0x10, 0x01, 0x00] as const;
/** The part of the header that identifies Allen & Heath dLive, without the version bytes. */
const SYSEX_PREFIX = SYSEX_HEADER.slice(0, 6);

// --- channel addressing ---------------------------------------------------------------------

export type ChannelKind = 'input' | 'main' | 'dca' | 'mute-group';

interface KindSpec {
  /** Added to the base MIDI channel. */
  offset: number;
  /** Note number of channel 1. */
  first: number;
  count: number;
  label: string;
  keyPrefix: string;
  hasFader: boolean;
}

export const KINDS: Record<ChannelKind, KindSpec> = {
  input: { offset: 0, first: 0x00, count: 128, label: 'Input', keyPrefix: 'ip', hasFader: true },
  main: { offset: 4, first: 0x30, count: 6, label: 'Main', keyPrefix: 'main', hasFader: true },
  dca: { offset: 4, first: 0x36, count: 24, label: 'DCA', keyPrefix: 'dca', hasFader: true },
  'mute-group': {
    offset: 4,
    first: 0x4e,
    count: 8,
    label: 'Mute group',
    keyPrefix: 'mute-group',
    hasFader: false,
  },
};

/** Where a channel sits in MIDI: a channel 0-15 and a note number. */
export interface Address {
  midi: number;
  note: number;
}

/**
 * The address of channel `number` (from 1) of a kind, given the base MIDI channel (0-11, i.e.
 * MIDI channel 1-12).
 */
export function addressOf(kind: ChannelKind, number: number, base: number): Address {
  const spec = KINDS[kind];
  if (!Number.isInteger(number) || number < 1 || number > spec.count) {
    throw new RangeError(`${spec.label} ${number} is out of range (1-${spec.count})`);
  }
  if (!Number.isInteger(base) || base < 0 || base > 11) {
    throw new RangeError(`Base MIDI channel ${base + 1} is out of range (1-12)`);
  }
  return { midi: base + spec.offset, note: spec.first + number - 1 };
}

export const addressKey = (a: Address) => `${a.midi}:${a.note}`;

// --- fader law --------------------------------------------------------------------------------

/** The fader value (0-127) as dB, or -Infinity at the bottom. */
export function faderToDb(lv: number): number {
  if (lv <= 0) return -Infinity;
  if (lv >= 17) return (lv - 107) / 2;
  return (lv * 64) / 127 - 54;
}

/** The fader value (0-127) nearest below a dB value, as the document's table rounds. */
export function dbToFader(db: number): number {
  if (db >= -45) return Math.min(127, Math.floor(107 + db * 2 + 1e-9));
  return Math.max(0, Math.floor(((db + 54) * 127) / 64 + 1e-9));
}

// --- messages sent -------------------------------------------------------------------------------

const byte = (n: number) => n & 0x7f;

export function muteMessage(a: Address, muted: boolean): Buffer {
  const status = 0x90 | a.midi;
  return Buffer.from([status, byte(a.note), muted ? 0x7f : 0x3f, status, byte(a.note), 0x00]);
}

export function faderMessage(a: Address, lv: number): Buffer {
  const status = 0xb0 | a.midi;
  return Buffer.from([status, 0x63, byte(a.note), status, 0x62, 0x17, status, 0x06, byte(lv)]);
}

const sysex = (...body: number[]) => Buffer.from([...SYSEX_HEADER, ...body.map(byte), 0xf7]);

export const getFaderMessage = (a: Address) => sysex(a.midi, 0x05, 0x0b, 0x17, a.note);
export const getMuteMessage = (a: Address) => sysex(a.midi, 0x05, 0x09, a.note);
export const getNameMessage = (a: Address) => sysex(a.midi, 0x01, a.note);

export const SCENE_COUNT = 500;

/** Recall scene `scene` (1-500) on the base MIDI channel (0-11). */
export function sceneRecallMessage(scene: number, base: number): Buffer {
  if (!Number.isInteger(scene) || scene < 1 || scene > SCENE_COUNT) {
    throw new RangeError(`Scene ${scene} is out of range (1-${SCENE_COUNT})`);
  }
  const index = scene - 1;
  return Buffer.from([0xb0 | base, 0x00, index >> 7, 0xc0 | base, index & 0x7f]);
}

// --- MIDI stream parsing --------------------------------------------------------------------------

export type MidiMessage =
  { kind: 'channel'; status: number; data: number[] } | { kind: 'sysex'; data: number[] };

/** Data bytes that follow each channel-message status (by high nibble). */
const DATA_LENGTH: Record<number, number> = {
  0x80: 2,
  0x90: 2,
  0xa0: 2,
  0xb0: 2,
  0xc0: 1,
  0xd0: 1,
  0xe0: 2,
};

/** Splits a MIDI byte stream into messages, expanding running status. */
export class MidiParser {
  #running = 0;
  #data: number[] = [];
  #sysex: number[] | undefined;

  push(chunk: Uint8Array): MidiMessage[] {
    const out: MidiMessage[] = [];
    for (const b of chunk) {
      if (b >= 0xf8) continue; // real-time bytes may appear anywhere and carry nothing for us
      if (b === 0xf0) {
        this.#sysex = [b];
        this.#running = 0;
        continue;
      }
      if (b === 0xf7) {
        if (this.#sysex) out.push({ kind: 'sysex', data: [...this.#sysex, b] });
        this.#sysex = undefined;
        continue;
      }
      if (this.#sysex) {
        if (b < 0x80) {
          this.#sysex.push(b);
          continue;
        }
        this.#sysex = undefined; // a status byte ends an unterminated SysEx; drop it
      }
      if (b >= 0x80) {
        // System common messages cancel running status; channel messages set it.
        this.#running = b < 0xf0 ? b : 0;
        this.#data = [];
        continue;
      }
      if (!this.#running) continue; // a stray data byte
      this.#data.push(b);
      if (this.#data.length === DATA_LENGTH[this.#running & 0xf0]) {
        out.push({ kind: 'channel', status: this.#running, data: this.#data });
        this.#data = [];
      }
    }
    return out;
  }
}

// --- decoding what the dLive sends ------------------------------------------------------------------

export type DliveEvent =
  | { type: 'mute'; address: Address; muted: boolean }
  | { type: 'fader'; address: Address; value: number }
  | { type: 'name'; address: Address; name: string }
  | { type: 'scene'; scene: number };

/** Turns MIDI messages into dLive events, keeping NRPN and bank state between messages. */
export class DliveDecoder {
  readonly #base: number;
  /** Per MIDI channel: the last NRPN channel (CC 63) and parameter (CC 62) selected. */
  #nrpn = new Map<number, { note?: number; param?: number }>();
  #bank = 0;

  constructor(base: number) {
    this.#base = base;
  }

  decode(message: MidiMessage): DliveEvent | undefined {
    if (message.kind === 'sysex') return this.#sysex(message.data);
    const midi = message.status & 0x0f;
    const [d1 = 0, d2 = 0] = message.data;
    switch (message.status & 0xf0) {
      case 0x90:
        if (d2 === 0) return undefined;
        return { type: 'mute', address: { midi, note: d1 }, muted: d2 >= 0x40 };
      case 0xb0: {
        if (d1 === 0x00 && midi === this.#base) {
          this.#bank = d2;
          return undefined;
        }
        const nrpn = this.#nrpn.get(midi) ?? {};
        this.#nrpn.set(midi, nrpn);
        if (d1 === 0x63) nrpn.note = d2;
        else if (d1 === 0x62) nrpn.param = d2;
        else if (d1 === 0x06 && nrpn.param === 0x17 && nrpn.note !== undefined) {
          return { type: 'fader', address: { midi, note: nrpn.note }, value: d2 };
        }
        return undefined;
      }
      case 0xc0: {
        if (midi !== this.#base) return undefined;
        const scene = this.#bank * 128 + d1 + 1;
        return scene <= SCENE_COUNT ? { type: 'scene', scene } : undefined;
      }
      default:
        return undefined;
    }
  }

  #sysex(data: number[]): DliveEvent | undefined {
    if (!SYSEX_PREFIX.every((b, i) => data[i] === b)) return undefined;
    // After the 8-byte header: 0N, command, ...
    const [midi, command, note] = data.slice(8);
    if (command === 0x02 && midi !== undefined && note !== undefined) {
      // Names come padded to 8 characters with nulls, which trim() leaves alone.
      const text = data.slice(11, -1).filter((b) => b !== 0);
      const name = String.fromCharCode(...text).trim();
      return { type: 'name', address: { midi, note }, name };
    }
    return undefined;
  }
}

// --- config parsing ------------------------------------------------------------------------

/** Parse "1-8, 12" into sorted unique numbers within 1..max. Throws with a readable message. */
export function parseNumberList(text: string, max: number, what: string): number[] {
  const numbers = new Set<number>();
  for (const part of text.split(',')) {
    const item = part.trim();
    if (!item) continue;
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(item);
    if (!match) throw new Error(`${what}: "${item}" is not a number or range like 1-8`);
    const from = Number(match[1]);
    const to = Number(match[2] ?? match[1]);
    if (from < 1 || to > max || from > to) {
      throw new Error(`${what}: "${item}" must be within 1-${max}`);
    }
    for (let n = from; n <= to; n++) numbers.add(n);
  }
  return [...numbers].sort((a, b) => a - b);
}

export interface SceneEntry {
  scene: number;
  label?: string;
}

/** Parse "1=Service default; 12=Walk-in; 20" into scenes with optional labels. */
export function parseSceneList(text: string): SceneEntry[] {
  const scenes = new Map<number, SceneEntry>();
  for (const part of text.split(/[;\n]/)) {
    const item = part.trim();
    if (!item) continue;
    const match = /^(\d+)\s*(?:=\s*(.*))?$/.exec(item);
    if (!match) throw new Error(`Scenes: "${item}" should look like 12=Walk-in`);
    const scene = Number(match[1]);
    if (scene < 1 || scene > SCENE_COUNT) {
      throw new Error(`Scenes: ${scene} must be within 1-${SCENE_COUNT}`);
    }
    const label = match[2]?.trim();
    scenes.set(scene, label ? { scene, label } : { scene });
  }
  return [...scenes.values()].sort((a, b) => a.scene - b.scene);
}
