/**
 * The Blackmagic Videohub Ethernet Protocol (v2.3), as documented in Blackmagic's
 * "Developer Information: Blackmagic Videohub Ethernet Protocol v2.3" (TCP port 9990).
 *
 * What the document specifies, and this module relies on:
 * - The server sends blocks: an all-caps header ending in ":", then lines, then a blank line.
 * - Each line ends with a newline; the document's legend allows line feed or carriage return,
 *   so both "\n" and "\r\n" are accepted.
 * - Unknown blocks, and unknown lines within known blocks, must be ignored.
 * - Ports are numbered from zero in the protocol (port 0 is port 1 on the chassis).
 * - Label lines are "<index> <label>"; routing lines are "<output> <input>"; lock lines are
 *   "<port> <O|L|U>" (O = locked by this client, L = locked by another, U = unlocked).
 * - After the initial dump, changes are sent as the same block holding only changed lines.
 * - A client changes something by sending a block of the same form; the server answers
 *   "ACK" or "NAK" (each followed by a blank line). "PING:" is a no-op answered with ACK.
 * - "<HEADER>:" followed by a blank line asks the server to resend that whole block.
 *
 * TODO: The document does not say which character encoding labels use, or how long they may
 * be. Labels are decoded as UTF-8; verify against a real Videohub with non-ASCII labels.
 * TODO: Some firmware may send blocks this document does not list (e.g. an end-of-prelude
 * marker in later protocol versions). They are ignored as unknown blocks, which the document
 * requires; the initial dump is treated as complete once the device, label and routing
 * blocks have all arrived.
 */

export interface RawBlock {
  /** The header without its trailing colon, e.g. "VIDEO OUTPUT ROUTING"; or "ACK" / "NAK". */
  header: string;
  lines: string[];
}

/** Splits the incoming byte stream into blocks. Feed it data as it arrives. */
export class BlockParser {
  #buffer = '';
  #current: RawBlock | undefined;

  /** Add received text; returns every block completed by it. */
  push(text: string): RawBlock[] {
    this.#buffer += text;
    const blocks: RawBlock[] = [];
    let newline: number;
    while ((newline = this.#buffer.search(/\r?\n|\r/)) !== -1) {
      const match = /\r?\n|\r/.exec(this.#buffer.slice(newline))!;
      // A lone "\r" at the very end might be the first half of "\r\n": wait for more data.
      if (match[0] === '\r' && newline === this.#buffer.length - 1) break;
      const line = this.#buffer.slice(0, newline);
      this.#buffer = this.#buffer.slice(newline + match[0].length);
      const block = this.#line(line);
      if (block) blocks.push(block);
    }
    return blocks;
  }

  #line(line: string): RawBlock | undefined {
    if (line.trim() === '') {
      const finished = this.#current;
      this.#current = undefined;
      return finished;
    }
    if (!this.#current) {
      const header = line.trim();
      this.#current = { header: header.endsWith(':') ? header.slice(0, -1) : header, lines: [] };
      return undefined;
    }
    this.#current.lines.push(line);
    return undefined;
  }
}

export type LockState = 'owned' | 'locked' | 'unlocked';

export interface DeviceInfo {
  present: boolean;
  /** The raw "Device present" value, e.g. "true", "false" or a firmware-update notice. */
  presence: string;
  modelName?: string;
  videoInputs?: number;
  videoOutputs?: number;
}

export type VideohubMessage =
  | { type: 'preamble'; version: string | undefined }
  | { type: 'device'; device: DeviceInfo }
  | { type: 'input-labels'; labels: Map<number, string> }
  | { type: 'output-labels'; labels: Map<number, string> }
  | { type: 'output-routing'; routes: Map<number, number> }
  | { type: 'output-locks'; locks: Map<number, LockState> }
  | { type: 'ack' }
  | { type: 'nak' }
  | { type: 'other'; header: string };

const LOCK_STATES: Record<string, LockState> = { O: 'owned', L: 'locked', U: 'unlocked' };

/** Turn a raw block into a typed message. Malformed lines are skipped, as the protocol asks. */
export function interpretBlock(block: RawBlock): VideohubMessage {
  switch (block.header) {
    case 'ACK':
      return { type: 'ack' };
    case 'NAK':
      return { type: 'nak' };
    case 'PROTOCOL PREAMBLE':
      return { type: 'preamble', version: fields(block.lines).get('Version') };
    case 'VIDEOHUB DEVICE':
      return { type: 'device', device: deviceInfo(fields(block.lines)) };
    case 'INPUT LABELS':
      return { type: 'input-labels', labels: labels(block.lines) };
    case 'OUTPUT LABELS':
      return { type: 'output-labels', labels: labels(block.lines) };
    case 'VIDEO OUTPUT ROUTING':
      return { type: 'output-routing', routes: pairs(block.lines, parseIndex) };
    case 'VIDEO OUTPUT LOCKS':
      return { type: 'output-locks', locks: pairs(block.lines, (v) => LOCK_STATES[v]) };
    default:
      return { type: 'other', header: block.header };
  }
}

function fields(lines: string[]): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon > 0) result.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return result;
}

function deviceInfo(values: Map<string, string>): DeviceInfo {
  const presence = values.get('Device present') ?? 'false';
  const info: DeviceInfo = { present: presence === 'true', presence };
  const model = values.get('Model name');
  const inputs = parseIndex(values.get('Video inputs') ?? '');
  const outputs = parseIndex(values.get('Video outputs') ?? '');
  if (model !== undefined) info.modelName = model;
  if (inputs !== undefined) info.videoInputs = inputs;
  if (outputs !== undefined) info.videoOutputs = outputs;
  return info;
}

function parseIndex(text: string): number | undefined {
  return /^\d+$/.test(text) ? Number(text) : undefined;
}

/** "<index> <label>" lines. The label is the rest of the line and may contain spaces. */
function labels(lines: string[]): Map<number, string> {
  const result = new Map<number, string>();
  for (const line of lines) {
    const match = /^(\d+)(?: (.*))?$/.exec(line);
    if (match) result.set(Number(match[1]), match[2] ?? '');
  }
  return result;
}

/** "<index> <value>" lines, keeping those whose value parses. */
function pairs<T>(lines: string[], parse: (value: string) => T | undefined): Map<number, T> {
  const result = new Map<number, T>();
  for (const line of lines) {
    const match = /^(\d+) (\S+)$/.exec(line.trim());
    if (!match) continue;
    const value = parse(match[2]!);
    if (value !== undefined) result.set(Number(match[1]), value);
  }
  return result;
}

// --- messages to the server ---------------------------------------------------------------

/** Route `input` to `output` (both zero-based). */
export function routeCommand(output: number, input: number): string {
  return `VIDEO OUTPUT ROUTING:\n${output} ${input}\n\n`;
}

export const PING = 'PING:\n\n';

/** Ask the server to resend a whole block, e.g. "VIDEO OUTPUT ROUTING". */
export function requestBlock(header: string): string {
  return `${header}:\n\n`;
}
