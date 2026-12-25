/**
 * Shure's "command strings": ASCII messages in angle brackets over TCP 2202.
 *
 *   < GET 1 CHAN_NAME >            ask
 *   < SET 1 AUDIO_MUTE ON >        change
 *   < REP 1 CHAN_NAME {VIP 1   } > the answer, also sent whenever a value changes
 *   < SAMPLE 1 ALL AX 095 035 >    levels, at the channel's METER_RATE
 *   < REP ERR >                    the last message was refused
 *
 * Written from Shure's documents: ULX-D 1.0 (2022-L), SLX-D 2.0 (2020-J) and Axient Digital 4
 * (2019-L). QLX-D is taken to match ULX-D, without the channel mute, as Companion's module does.
 * The families name the same things differently and pack samples differently; this file turns them
 * all into one shape, so nobody has to say which model they have.
 */

export type ShureMessage =
  | { type: 'report'; channel: number | null; property: string; value: string }
  | { type: 'sample'; channel: number; fields: string[] }
  | { type: 'error' };

/** Longer than any message; more than this without an end isn't this protocol. */
const MAX_PENDING = 4_096;

/** Splits the stream into messages. Names in braces may themselves contain `<` and `>`. */
export class ShureParser {
  #pending = '';

  push(chunk: string): ShureMessage[] {
    this.#pending += chunk;
    const messages: ShureMessage[] = [];
    let start = this.#pending.indexOf('<');
    while (start !== -1) {
      const end = messageEnd(this.#pending, start + 1);
      if (end === -1) break;
      const message = parseMessage(this.#pending.slice(start + 1, end));
      if (message) messages.push(message);
      this.#pending = this.#pending.slice(end + 1);
      start = this.#pending.indexOf('<');
    }
    if (start === -1 || this.#pending.length > MAX_PENDING) this.#pending = '';
    return messages;
  }
}

function messageEnd(text: string, from: number): number {
  let inBraces = false;
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === '{') inBraces = true;
    else if (char === '}') inBraces = false;
    else if (char === '>' && !inBraces) return i;
  }
  return -1;
}

export function parseMessage(body: string): ShureMessage | undefined {
  const text = body.trim();
  if (/^REP\s+ERR\b/.test(text)) return { type: 'error' };
  const sample = /^SAMPLE\s+(\d+)\s+ALL\s+(.+)$/.exec(text);
  if (sample) {
    return { type: 'sample', channel: Number(sample[1]), fields: sample[2]!.split(/\s+/) };
  }
  const report = /^REP\s+(?:(\d+)\s+)?([A-Z]\w*)\s*(.*)$/s.exec(text);
  if (!report) return undefined;
  return {
    type: 'report',
    channel: report[1] === undefined ? null : Number(report[1]),
    property: report[2]!,
    // Texts come in braces, padded with spaces.
    value: report[3]!.replace(/^\{(.*)\}$/s, '$1').trim(),
  };
}

export const getAll = '< GET 0 ALL >';
export const getMeterRate = (channel: number) => `< GET ${channel} METER_RATE >`;
export const setMeterRate = (channel: number, ms: number) =>
  `< SET ${channel} METER_RATE ${String(ms).padStart(5, '0')} >`;
export const setMute = (channel: number, value: 'ON' | 'OFF' | 'TOGGLE') =>
  `< SET ${channel} AUDIO_MUTE ${value} >`;

// --- channels ---------------------------------------------------------------------------------

/** What is known of a channel. Undefined: never reported. Null: reported as unknown. */
export interface Channel {
  name?: string;
  frequencyMHz?: number;
  /** The receiver's own mute. SLX-D and QLX-D have none. */
  muted?: boolean;
  meterRate?: number;
  /** The transmitter model being received, null when there is none. */
  transmitter?: string | null;
  /** The transmitter's mute switch, null when it has none or there is no transmitter. */
  transmitterMuted?: boolean | null;
  batteryPercent?: number | null;
  /** 0 to 5. */
  batteryBars?: number | null;
  batteryMinutes?: number | null;
}

const numberOr = (value: string, isKnown: (n: number) => boolean): number | null => {
  const n = Number(value);
  return value !== '' && Number.isInteger(n) && isKnown(n) ? n : null;
};
const isUnknown = (value: string) => value === '' || /^UNKN/.test(value);

/** Record a report in `channel`. False if it says nothing this driver uses. */
export function applyReport(channel: Channel, property: string, value: string): boolean {
  switch (property) {
    case 'CHAN_NAME':
      channel.name = value;
      return true;
    case 'FREQUENCY': {
      const kHz = numberOr(value, (n) => n > 0);
      if (kHz === null) return false;
      channel.frequencyMHz = kHz / 1000;
      return true;
    }
    case 'AUDIO_MUTE':
      channel.muted = value === 'ON';
      return true;
    case 'METER_RATE':
      channel.meterRate = Number(value);
      return true;
    case 'TX_TYPE': // ULX-D, QLX-D
    case 'TX_MODEL': // SLX-D, Axient
      channel.transmitter = isUnknown(value) ? null : value;
      return true;
    case 'TX_MUTE_STATUS': // ULX-D, QLX-D: only ULXD6 and ULXD8 transmitters say
      channel.transmitterMuted = isUnknown(value) ? null : value === 'ON';
      return true;
    case 'TX_MUTE_MODE_STATUS': // Axient, where ON means the opposite: audio is on
      channel.transmitterMuted = isUnknown(value) ? null : value === 'MUTE';
      return true;
    case 'BATT_CHARGE':
    case 'TX_BATT_CHARGE_PERCENT':
      channel.batteryPercent = numberOr(value, (n) => n <= 100);
      return true;
    case 'BATT_BARS':
    case 'TX_BATT_BARS':
      channel.batteryBars = numberOr(value, (n) => n <= 5);
      return true;
    case 'BATT_RUN_TIME':
    case 'TX_BATT_MINS':
      // 65533 to 65535: a fault, still calculating, unknown.
      channel.batteryMinutes = numberOr(value, (n) => n < 65_533);
      return true;
    default:
      return false;
  }
}

/** Battery left. Only rechargeable packs report a percentage; for others a bar is 20 %. */
export function batteryPercent(channel: Channel): number | null {
  return channel.batteryPercent ?? (channel.batteryBars == null ? null : channel.batteryBars * 20);
}

/**
 * `off`: no transmitter is received (switched off, out of range or on another frequency). `on`: one
 * is, and it doesn't say whether it is muted. Null until the receiver has said.
 */
export function packState(channel: Channel): 'off' | 'on' | 'live' | 'muted' | null {
  if (channel.transmitter === undefined) return null;
  if (channel.transmitter === null) return 'off';
  if (channel.transmitterMuted == null) return 'on';
  return channel.transmitterMuted ? 'muted' : 'live';
}

// --- samples ----------------------------------------------------------------------------------

export interface Levels {
  audioDb: number;
  /** Of the antenna receiving best. */
  rfDbm: number;
  /** No antenna has a usable signal. SLX-D doesn't say, so it is always false there. */
  noSignal: boolean;
}

/**
 * The levels in a sample, or undefined if it isn't in a known form:
 *
 * - ULX-D, QLX-D: `antennas rf audio`, offset by 128 and 50
 * - SLX-D: `audioPeak audioRms rf`, offset by 120
 * - Axient: `quality leds audioPeak audioRms`, then `antennas` and `leds rf` for each antenna; both
 *   repeat for a second frequency. Offset by 120.
 */
export function parseSample(fields: string[]): Levels | undefined {
  let levels: Levels;
  if (fields.length === 3 && /^[ABX]{2}$/.test(fields[0]!)) {
    levels = {
      audioDb: Number(fields[2]) - 50,
      rfDbm: Number(fields[1]) - 128,
      noSignal: fields[0] === 'XX',
    };
  } else if (fields.length === 3) {
    levels = {
      audioDb: Number(fields[0]) - 120,
      rfDbm: Number(fields[2]) - 120,
      noSignal: false,
    };
  } else if (fields.length >= 9) {
    let best = -Infinity;
    let antennas = '';
    for (let i = 4; i < fields.length;) {
      if (/^[XRB]+$/.test(fields[i]!)) {
        antennas += fields[i];
        i += 1;
      } else {
        best = Math.max(best, Number(fields[i + 1]));
        i += 2;
      }
    }
    levels = {
      audioDb: Number(fields[2]) - 120,
      rfDbm: best - 120,
      noSignal: /^X+$/.test(antennas),
    };
  } else {
    return undefined;
  }
  return Number.isFinite(levels.audioDb) && Number.isFinite(levels.rfDbm) ? levels : undefined;
}

/**
 * Signal bars, 0 to 4. Shure's documents don't give the front panel's steps; these are the ones
 * Companion's module uses, without its top one (-25 dBm), which only a pack beside the antenna gets.
 */
export function rfBars({ rfDbm, noSignal }: Levels): number {
  if (noSignal) return 0;
  return [-90, -83, -77, -70].filter((step) => rfDbm >= step).length;
}
