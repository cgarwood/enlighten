/**
 * Writing config files for the editors, keeping what each write replaced.
 *
 * Every write first copies the files it is about to change into `<dir>/<time>/`, next to a
 * `history.json` that says who changed what, so any publish can be looked at or undone.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const KEEP = 50;

export interface HistoryBase {
  id: string;
  at: number;
  by: string;
  /** File → whether it existed before (false: publishing created it). */
  files: Record<string, boolean>;
}

/** Write then rename, so a crash never leaves half a file. */
export function writeSafely(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

/** `About` is what an entry says besides who, when and which files. */
export class FileHistory<About extends object = object> {
  readonly #root: string;
  readonly #dir: string;

  /** `dir` is where the copies go, relative to the config folder `root`. */
  constructor(root: string, dir: string) {
    this.#root = root;
    this.#dir = path.join(root, dir);
  }

  /** Back up the files about to change, then write them (null: remove). Paths must be checked. */
  write(texts: Record<string, string | null>, by: string, about: About): string {
    let at = Date.now();
    const idAt = () => new Date(at).toISOString().replace(/[:.]/g, '-');
    while (existsSync(path.join(this.#dir, idAt()))) at++;
    const id = idAt();
    const dir = path.join(this.#dir, id);
    const entry = { id, at, by, ...about, files: {} as Record<string, boolean> };
    mkdirSync(dir, { recursive: true });
    for (const rel of Object.keys(texts)) {
      const current = path.join(this.#root, rel);
      entry.files[rel] = existsSync(current);
      if (entry.files[rel]) {
        const target = path.join(dir, rel);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, readFileSync(current));
      }
    }
    writeFileSync(path.join(dir, 'history.json'), JSON.stringify(entry, null, 2));

    for (const [rel, text] of Object.entries(texts)) {
      const abs = path.join(this.#root, rel);
      if (text !== null) {
        writeSafely(abs, text);
        continue;
      }
      rmSync(abs, { force: true });
      // Remove the folder too when that leaves it empty (a deleted dashboard).
      try {
        rmdirSync(path.dirname(abs));
      } catch {
        // Not empty, or the folder itself.
      }
    }
    for (const old of this.list().slice(KEEP)) {
      rmSync(path.join(this.#dir, old.id), { recursive: true, force: true });
    }
    return id;
  }

  /** Newest first. */
  list(): (HistoryBase & About)[] {
    let names: string[];
    try {
      names = readdirSync(this.#dir);
    } catch {
      return [];
    }
    const out: (HistoryBase & About)[] = [];
    for (const name of names) {
      try {
        out.push(
          JSON.parse(readFileSync(path.join(this.#dir, name, 'history.json'), 'utf8')) as never,
        );
      } catch {
        // Not a history entry.
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /** The files as they were before a write, by file (null: it didn't exist). */
  files(id: string): Record<string, string | null> | undefined {
    const entry = this.list().find((h) => h.id === id);
    if (!entry) return undefined;
    return Object.fromEntries(
      Object.entries(entry.files).map(([rel, existed]) => [
        rel,
        existed ? readFileSync(path.join(this.#dir, entry.id, rel), 'utf8') : null,
      ]),
    );
  }
}
