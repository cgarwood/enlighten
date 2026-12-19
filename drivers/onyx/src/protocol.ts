/**
 * ONYX telnet protocol: replies, cuelist lists and commands.
 *
 * Sources:
 * - "Telnet and UDP Commands", ONYX manual
 *   (support.obsidiancontrol.com/Content/Onyx_Manual/Networking/Telnet_and_UDP_Commands.htm):
 *   the commands ONYX's own server takes (ONYX 4.10 and later).
 * - ONYX Manager's `help` output and reply examples, as recorded by the onyx_lighting Dart
 *   library (github.com/jeffmikels/onyx_lighting_dart) and the Bitfocus Companion module
 *   (github.com/bitfocus/companion-module-obsidiancontrol-onyx, tests/parse.test.js).
 * - Obsidian forum topics 7540 (both servers take `SetQLLevel`) and 8913 (`QLActive` and
 *   the other queries exist only in Manager; point cues don't work through Manager).
 *
 * ONYX Manager replies in two shapes, lines ending CRLF:
 *
 *   info:  200-*****Welcome to Onyx Manager v4.0.1010 build 0!*****
 *          200-Type HELP for a list of available commands
 *          200
 *
 *          400-I never heard that command before... are you sure?
 *          400-Type HELP for a list of commands
 *          400 hello
 *
 *   data:  200 Ok
 *          00018 - Actual Chaos
 *          00101 - BOL 8/26
 *          .
 *
 * The Dart library notes that Manager sometimes sends "200 Ok" with no data and no "." for a
 * command it recognises but can't parse, so the parser can also close a data reply when the
 * next reply starts, and the driver closes one after a quiet moment (`flush`).
 *
 * ONYX's own server's replies are not documented; a Companion issue (#29) reports "400" for
 * `QLActive`. Anything that isn't one of the shapes above comes out as a `text` reply.
 */

export const DEFAULT_PORT = 2323;
/** The highest cuelist number accepted in config. ONYX numbers cuelists from 1. */
export const MAX_CUELIST = 99_999;

export type Reply =
  /** `NNN-line` … `NNN[ text]`. */
  | { kind: 'info'; code: number; lines: string[] }
  /** `NNN status` then data lines then `.`; `terminated` is false if the `.` never came. */
  | { kind: 'data'; code: number; status: string; lines: string[]; terminated: boolean }
  /** A line outside any reply. */
  | { kind: 'text'; text: string };

const INFO_LINE = /^(\d{3})-(.*)$/;
const STATUS_LINE = /^(\d{3})(?: (.*))?$/;

/** Splits the telnet stream into replies. Feed it text as it arrives. */
export class ReplyParser {
  #partial = '';
  #info: { code: number; lines: string[] } | undefined;
  #data: { code: number; status: string; lines: string[] } | undefined;

  push(text: string): Reply[] {
    const out: Reply[] = [];
    const lines = (this.#partial + text).split(/\r?\n/);
    this.#partial = lines.pop() ?? '';
    for (const line of lines) this.#line(line, out);
    return out;
  }

  /** True while a data reply has started but not ended. */
  get open(): boolean {
    return this.#data !== undefined || this.#info !== undefined;
  }

  /** Close a data reply whose "." hasn't come (see the file comment). */
  flush(): Reply[] {
    const out: Reply[] = [];
    this.#closeData(out, false);
    if (this.#info) {
      out.push({ kind: 'info', code: this.#info.code, lines: this.#info.lines });
      this.#info = undefined;
    }
    return out;
  }

  #closeData(out: Reply[], terminated: boolean) {
    if (!this.#data) return;
    out.push({ kind: 'data', ...this.#data, terminated });
    this.#data = undefined;
  }

  #line(raw: string, out: Reply[]) {
    // Telnet negotiation bytes (IAC …) would show up as stray characters; ONYX isn't known to
    // send any, but drop control characters so a name never carries them.
    // eslint-disable-next-line no-control-regex
    const line = raw.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trimEnd();

    const info = INFO_LINE.exec(line);
    if (info) {
      this.#closeData(out, false);
      const code = Number(info[1]);
      if (this.#info && this.#info.code !== code) this.flush().forEach((r) => out.push(r));
      this.#info ??= { code, lines: [] };
      this.#info.lines.push(info[2]!);
      return;
    }

    const status = STATUS_LINE.exec(line);
    if (status) {
      const code = Number(status[1]);
      if (this.#info) {
        if (status[2]) this.#info.lines.push(status[2]);
        out.push({ kind: 'info', code: this.#info.code, lines: this.#info.lines });
        this.#info = undefined;
        return;
      }
      this.#closeData(out, false);
      if (code >= 400) {
        // An error on one line ("400" from ONYX's own server) carries no data.
        out.push({ kind: 'data', code, status: status[2] ?? '', lines: [], terminated: true });
      } else {
        this.#data = { code, status: status[2] ?? '', lines: [] };
      }
      return;
    }

    if (line === '.') {
      this.#closeData(out, true);
      return;
    }
    if (this.#data) {
      if (line) this.#data.lines.push(line);
      return;
    }
    if (this.#info) {
      this.#info.lines.push(line);
      return;
    }
    if (line) out.push({ kind: 'text', text: line });
  }
}

export interface CuelistInfo {
  number: number;
  name: string;
}

const CUELIST_LINE = /^(\d+)\s+-\s?(.*)$/;

/** Parse the data lines of `QLList` or `QLActive`: "00018 - Actual Chaos". */
export function parseCuelistLines(lines: string[]): CuelistInfo[] {
  const out: CuelistInfo[] = [];
  for (const line of lines) {
    const match = CUELIST_LINE.exec(line.trim());
    if (match) out.push({ number: Number(match[1]), name: match[2]!.trim() });
  }
  return out;
}

const NO_ACTIVE = /^no active/i;

/**
 * Cuelists from a `QLList` reply, or undefined if the reply isn't one: an error, or a late
 * reply to some other command. Replies carry no id, so the content is the only check.
 */
export function parseListReply(reply: Reply): CuelistInfo[] | undefined {
  if (reply.kind !== 'data' || reply.code >= 400) return undefined;
  const list = parseCuelistLines(reply.lines);
  if (list.length === 0 || list.length !== reply.lines.length) return undefined;
  return list;
}

/** The active cuelist numbers from a `QLActive` reply, or undefined if the reply isn't one. */
export function parseActiveReply(reply: Reply): Set<number> | undefined {
  if (reply.kind !== 'data' || reply.code >= 400) return undefined;
  if (reply.lines.length === 1 && NO_ACTIVE.test(reply.lines[0]!)) return new Set();
  const list = parseCuelistLines(reply.lines);
  if (list.length === 0 || list.length !== reply.lines.length) return undefined;
  return new Set(list.map((c) => c.number));
}

/** Parse a Yes/No reply (`IsMxRun`, `IsQLActive`). Undefined if it's neither. */
export function parseYesNo(reply: Reply): boolean | undefined {
  if (reply.kind !== 'data' || reply.code >= 400) return undefined;
  const word = reply.lines[0]?.trim().toLowerCase();
  if (word === 'yes') return true;
  if (word === 'no') return false;
  return undefined;
}

/** The version from Manager's welcome banner, if this is one. */
export function managerVersion(reply: Reply): string | undefined {
  if (reply.kind !== 'info') return undefined;
  for (const line of reply.lines) {
    const match = /Onyx Manager\s+v?([\w.]+)/i.exec(line);
    if (match) return match[1];
  }
  return undefined;
}

export function replyText(reply: Reply): string {
  switch (reply.kind) {
    case 'text':
      return reply.text;
    case 'info':
      return `${reply.code} ${reply.lines.join(' / ')}`.trim();
    case 'data':
      return [`${reply.code} ${reply.status}`.trim(), ...reply.lines].join(' / ');
  }
}

export function isError(reply: Reply): boolean {
  return reply.kind !== 'text' && reply.code >= 400;
}

// --- commands ----------------------------------------------------------------------------------

const assertCuelist = (n: number) => {
  if (!Number.isInteger(n) || n < 1 || n > MAX_CUELIST) {
    throw new RangeError(`Cuelist ${n} is not a valid cuelist number`);
  }
};

export const commands = {
  go: (n: number) => (assertCuelist(n), `GQL ${n}`),
  release: (n: number) => (assertCuelist(n), `RQL ${n}`),
  /** Pause, or step back if not fading: the console's Pause/Back key. */
  pause: (n: number) => (assertCuelist(n), `PQL ${n}`),
  /** Level 0-255. Both servers take `SetQLLevel`; only ONYX's own also takes `SQL`. */
  level: (n: number, level: number) => {
    assertCuelist(n);
    return `SetQLLevel ${n},${Math.max(0, Math.min(255, Math.round(level)))}`;
  },
  releaseAll: 'RAQL',
  releaseAllDimmerFirst: 'RAQLDF',
  releaseAllAndOverrides: 'RAQLO',
  releaseOverrides: 'RAO',
  clearProgrammer: 'CLRCLR',
  // Manager only:
  listCuelists: 'QLList',
  activeCuelists: 'QLActive',
  isOnyxRunning: 'IsMxRun',
} as const;

// --- config ------------------------------------------------------------------------------------

/**
 * Parse the Cuelists field: groups separated by ";" or new lines; each group is either a
 * comma-separated list of numbers and ranges ("1-20, 101") or one numbered name ("5=Walk-in").
 * Returns cuelist number → name given in config (undefined when not named).
 */
export function parseCuelistSpec(text: string): Map<number, string | undefined> {
  const out = new Map<number, string | undefined>();
  for (const group of text.split(/[;\n]/)) {
    const item = group.trim();
    if (!item) continue;
    const named = /^(\d+)\s*=\s*(.*)$/.exec(item);
    if (named) {
      const n = Number(named[1]);
      checkRange(n, item);
      const name = named[2]!.trim();
      out.set(n, name || out.get(n));
      continue;
    }
    for (const part of item.split(',')) {
      const p = part.trim();
      if (!p) continue;
      const range = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(p);
      if (!range) {
        throw new Error(`Cuelists: "${p}" should be a number, a range like 1-20, or 5=Walk-in`);
      }
      const from = Number(range[1]);
      const to = Number(range[2] ?? range[1]);
      checkRange(from, p);
      checkRange(to, p);
      if (from > to) throw new Error(`Cuelists: "${p}" runs backwards`);
      if (to - from > 1000) throw new Error(`Cuelists: "${p}" is more than 1000 cuelists`);
      for (let n = from; n <= to; n++) if (!out.has(n)) out.set(n, undefined);
    }
  }
  return out;
}

function checkRange(n: number, item: string) {
  if (n < 1 || n > MAX_CUELIST) {
    throw new Error(`Cuelists: "${item}" must be within 1-${MAX_CUELIST}`);
  }
}
