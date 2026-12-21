/**
 * RossTalk: Ross Video's line protocol. A command is one line of ASCII text, such as `GPI 5`,
 * `CC 2:7` or `MEM 3:1`, ended with CR LF, sent over TCP to port 7788. Carbonite, XPression,
 * DashBoard panels and many third-party tools speak it; most devices send no reply.
 */
import type { RossTalkEvent } from '@enlighten/core';

export const ROSSTALK_PORT = 7788;

/** Longest line accepted from a sender; anything longer is dropped. */
export const MAX_LINE = 1000;

/** A command to send: the line with its terminator. */
export function encodeCommand(command: string): string {
  return `${command.trim()}\r\n`;
}

/**
 * A received line as an event: `gpi 5` is command `GPI`, args `5`, text `GPI 5`. Returns
 * undefined for a blank line.
 */
export function parseLine(line: string): RossTalkEvent | undefined {
  const trimmed = line.trim();
  if (trimmed === '') return undefined;
  const match = /^(\S+)\s*(.*)$/.exec(trimmed)!;
  const command = match[1]!.toUpperCase().slice(0, 100);
  const args = match[2]!.trim();
  return { command, args, text: args === '' ? command : `${command} ${args}` };
}

/**
 * Splits a TCP stream into lines. Senders end lines with CR LF, LF or CR; a sender that closes
 * the connection without a final line break still has its last command read (see `end`).
 */
export class LineSplitter {
  #buffer = '';
  #overflowing = false;

  /** Feed received text; returns the complete lines. */
  push(chunk: string): string[] {
    this.#buffer += chunk;
    const lines: string[] = [];
    for (;;) {
      const at = this.#buffer.search(/[\r\n]/);
      if (at < 0) break;
      const line = this.#buffer.slice(0, at);
      this.#buffer = this.#buffer.slice(at + 1);
      // A dropped over-long line ends at its line break; what follows is a fresh line.
      if (this.#overflowing) this.#overflowing = false;
      else if (line.length <= MAX_LINE) lines.push(line);
    }
    if (this.#buffer.length > MAX_LINE) {
      this.#buffer = '';
      this.#overflowing = true;
    }
    return lines;
  }

  /** The connection ended: whatever is left is the last line. */
  end(): string[] {
    const rest = this.#overflowing ? '' : this.#buffer;
    this.#buffer = '';
    this.#overflowing = false;
    return rest === '' ? [] : [rest];
  }
}
