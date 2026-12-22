/** Reading the "Variables" and "Live buttons" settings. */

/** Where a button is, as Companion writes it: pages from 1, rows and columns from 0. */
export interface Location {
  page: number;
  row: number;
  column: number;
}

export interface Variable {
  /** The entity's key, e.g. `atem.pgm1_input`. */
  key: string;
  /** The connection's label, or undefined for a custom variable. */
  connection: string | undefined;
  name: string;
}

/** Each live button is an entity and a picture; more than this is surely a typing mistake. */
export const MAX_BUTTONS = 512;

export const locationText = ({ page, row, column }: Location) => `${page}/${row}/${column}`;
export const buttonKey = ({ page, row, column }: Location) => `button-${page}-${row}-${column}`;

/** A name as part of an entity key. */
export const keyPart = (text: string) =>
  text.toLowerCase().replace(/[^a-z0-9._-]+/g, '-') || 'unnamed';

const itemsOf = (text: string) => text.split(/[\s,;]+/).filter((item) => item !== '');

/** `atem:pgm1_input`, `custom:cue` or either as Companion writes it in text, `$(atem:…)`. */
export function parseVariables(text: string): Variable[] {
  const found = new Map<string, Variable>();
  const sources = new Map<string, string>();
  for (const item of itemsOf(text)) {
    const match = /^(?:\$\(([^:()]+):([^()]+)\)|([^:()$]+):([^()]+))$/.exec(item);
    if (!match) throw new Error(`"${item}" isn’t a variable; write it like atem:pgm1_input`);
    let connection: string | undefined = match[1] ?? match[3]!;
    let name = match[2] ?? match[4]!;
    // Before 4.0 custom variables were written $(internal:custom_name).
    if (connection === 'internal' && name.startsWith('custom_')) {
      connection = 'custom';
      name = name.slice('custom_'.length);
    }
    const key = `${keyPart(connection)}.${keyPart(name)}`;
    const source = `${connection}:${name}`;
    const other = sources.get(key);
    if (other !== undefined && other !== source) {
      throw new Error(`"${other}" and "${source}" are too alike to tell apart`);
    }
    sources.set(key, source);
    found.set(key, { key, connection: connection === 'custom' ? undefined : connection, name });
  }
  return [...found.values()];
}

/** `1` (a page), `1/0/2` (a button) or `1/0/0-1/1/3` (a block on one page). */
export function parseButtons(text: string, size: { rows: number; columns: number }): Location[] {
  const found = new Map<string, Location>();
  // Allow spaces around the dash of a block.
  for (const item of itemsOf(text.replace(/\s*-\s*/g, '-'))) {
    const match = /^(\d+)(?:\/(\d+)\/(\d+)(?:-(\d+)\/(\d+)\/(\d+))?)?$/.exec(item);
    if (!match)
      throw new Error(`"${item}" isn’t a page (1), button (1/0/2) or block (1/0/0-1/1/3)`);
    const [page, row, column, endPage, endRow, endColumn] = match
      .slice(1)
      .map((n) => (n === undefined ? undefined : Number(n)));
    if (page === 0) throw new Error(`"${item}": pages start at 1`);
    if (endPage !== undefined && endPage !== page) {
      throw new Error(`"${item}": a block must stay on one page`);
    }
    const rows = row === undefined ? [0, size.rows - 1] : [row, endRow ?? row];
    const columns = column === undefined ? [0, size.columns - 1] : [column, endColumn ?? column];
    if (rows[0]! > rows[1]! || columns[0]! > columns[1]!) {
      throw new Error(`"${item}": a block goes from its top left to its bottom right button`);
    }
    for (let r = rows[0]!; r <= rows[1]!; r++) {
      for (let c = columns[0]!; c <= columns[1]!; c++) {
        const location = { page: page!, row: r, column: c };
        found.set(locationText(location), location);
        if (found.size > MAX_BUTTONS) throw new Error(`More than ${MAX_BUTTONS} live buttons`);
      }
    }
  }
  return [...found.values()];
}
