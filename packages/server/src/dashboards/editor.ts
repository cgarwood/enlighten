/**
 * The visual dashboard editor's side of the server: the files it edits, drafts, publishing and
 * history.
 *
 * The editor works on whole files as values ({@link RawValue}, includes kept as links). Its
 * changes stay in a **draft** per dashboard (`.drafts/<id>.json`) that panels never see, until
 * **publish** writes them. Publishing:
 *
 * 1. refuses files that say `editor: false`, and files changed on disk since the draft read them
 *    (unless forced);
 * 2. writes each file to text and reads it back, to be sure the text says what the draft does;
 * 3. checks the whole folder with the draft on top, and refuses if that adds an error;
 * 4. copies the files it replaces into `.history/<time>/`, then writes.
 */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { type Issue, type RawValue } from '@enlighten/core/dashboard';
import type { Logger } from '../logger.ts';
import { HELP_DIR } from './help.ts';
import { fileKind, hashText, readRaw, writeRaw, type FileKind, type Migration } from './raw.ts';
import type { DashboardService } from './service.ts';

const DRAFTS_DIR = '.drafts';
const HISTORY_DIR = '.history';
const KEEP_HISTORY = 50;
/** Folders and files the editor leaves alone: help is Markdown, the rest belong to automations. */
const SKIP_DIRS = new Set([HELP_DIR, 'automations', 'scripts', 'scenes']);
const SKIP_FILES = new Set(['service-lock.yaml']);
const ASSET = /\.(png|jpe?g|webp|gif|svg|css)$/i;

export const DraftId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'use lowercase letters, digits, - and _');

export interface WorkspaceFile {
  /** Null when the file won't parse; see `error`. */
  value: RawValue | null;
  hash: string;
  kind: FileKind;
  /** False when the file says `editor: false`, or won't parse. */
  editable: boolean;
  migration: Migration;
  error?: string | undefined;
}

export interface Workspace {
  files: Record<string, WorkspaceFile>;
  /** Dashboard id → its file. */
  dashboards: Record<string, string>;
  /** Images and stylesheets, for pickers. */
  assets: string[];
  context: ReturnType<DashboardService['context']>;
  help: {
    id: string;
    title: string;
    category?: string | undefined;
    pages: string[];
    html: string;
  }[];
  /** Dashboards with a draft, and who last changed it. */
  drafts: DraftSummary[];
}

export interface DraftFile {
  /** The file's hash when the draft first changed it; null if it didn't exist. */
  base: string | null;
  /** The new contents, or null to remove the file. */
  value: RawValue | null;
}

export const DraftBody = z.object({
  files: z.record(z.string(), z.object({ base: z.string().nullable(), value: z.unknown() })),
});

export interface Draft {
  dashboard: string;
  files: Record<string, DraftFile>;
  updatedAt: number;
  updatedBy: string;
}

export interface DraftSummary {
  dashboard: string;
  /** The dashboard's title in the draft, when the draft has its file. */
  title?: string | undefined;
  updatedAt: number;
  updatedBy: string;
  files: number;
}

export type PublishResult =
  | { ok: true; written: string[]; removed: string[]; history: string }
  | { ok: false; reason: 'conflict'; files: string[] }
  | { ok: false; reason: 'readonly'; files: string[] }
  | { ok: false; reason: 'invalid'; issues: Issue[] }
  | { ok: false; reason: 'empty' };

export interface HistoryEntry {
  id: string;
  at: number;
  by: string;
  dashboard: string;
  /** File → whether it existed before (false: publishing created it). */
  files: Record<string, boolean>;
}

export class EditorError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const issueKey = (i: Issue) => [i.severity, i.dashboard, i.file, i.path, i.message].join('|');

export class DashboardEditor {
  readonly #root: string;
  readonly #dashboards: DashboardService;
  readonly #log: Logger;

  constructor(options: { dashboards: DashboardService; log: Logger }) {
    this.#dashboards = options.dashboards;
    this.#root = options.dashboards.root;
    this.#log = options.log;
  }

  #abs(rel: string): string {
    const abs = path.resolve(this.#root, rel);
    if (!abs.startsWith(this.#root + path.sep)) throw new EditorError(`Bad path: ${rel}`);
    return abs;
  }

  /** A path the editor may write: YAML, inside the folder, not in a folder it leaves alone. */
  #checkWritable(rel: string): void {
    const parts = rel.split('/');
    if (
      !/\.ya?ml$/.test(rel) ||
      parts.some((p) => p === '' || p === '.' || p === '..' || p.startsWith('.')) ||
      SKIP_DIRS.has(parts[0]!) ||
      SKIP_FILES.has(rel)
    ) {
      throw new EditorError(`The editor can't write ${rel}`);
    }
    this.#abs(rel);
  }

  #readText(rel: string): string | undefined {
    try {
      return readFileSync(this.#abs(rel), 'utf8');
    } catch {
      return undefined;
    }
  }

  #walk(dir = ''): { yaml: string[]; assets: string[] } {
    const yaml: string[] = [];
    const assets: string[] = [];
    let names: string[];
    try {
      names = readdirSync(path.join(this.#root, dir)).sort();
    } catch {
      return { yaml, assets };
    }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const rel = dir ? `${dir}/${name}` : name;
      let stat;
      try {
        stat = statSync(path.join(this.#root, rel));
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (!dir && SKIP_DIRS.has(name)) continue;
        const inner = this.#walk(rel);
        yaml.push(...inner.yaml);
        assets.push(...inner.assets);
      } else if (/\.ya?ml$/.test(name)) {
        if (!SKIP_FILES.has(rel)) yaml.push(rel);
      } else if (ASSET.test(name)) {
        assets.push(rel);
      }
    }
    return { yaml, assets };
  }

  /** One file as the editor sees it. */
  readFile(rel: string): WorkspaceFile | undefined {
    const text = this.#readText(rel);
    if (text === undefined) return undefined;
    const hash = hashText(text);
    try {
      const { value, migration } = readRaw(text);
      const editable = !(
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        value.editor === false
      );
      return { value, hash, kind: fileKind(rel, value), editable, migration };
    } catch (error) {
      return {
        value: null,
        hash,
        kind: fileKind(rel, null),
        editable: false,
        migration: { notes: 0, dropped: [], expanded: false },
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  workspace(): Workspace {
    const { yaml, assets } = this.#walk();
    const files: Record<string, WorkspaceFile> = {};
    for (const rel of yaml) {
      const file = this.readFile(rel);
      if (file) files[rel] = file;
    }
    return {
      files,
      dashboards: this.#dashboards.dashboardFiles(),
      assets,
      context: this.#dashboards.context(),
      help: Object.values(this.#dashboards.helpTopics()).map(
        ({ id, title, category, pages, html }) => ({ id, title, category, pages, html }),
      ),
      drafts: this.drafts(),
    };
  }

  // ---------- Drafts ----------

  #draftFile(id: string): string {
    return path.join(this.#root, DRAFTS_DIR, `${DraftId.parse(id)}.json`);
  }

  draft(id: string): Draft | undefined {
    try {
      return JSON.parse(readFileSync(this.#draftFile(id), 'utf8')) as Draft;
    } catch {
      return undefined;
    }
  }

  drafts(): DraftSummary[] {
    let names: string[];
    try {
      names = readdirSync(path.join(this.#root, DRAFTS_DIR));
    } catch {
      return [];
    }
    const out: DraftSummary[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const draft = this.draft(name.slice(0, -5));
      if (draft) {
        const own = Object.entries(draft.files).find(([f]) =>
          new RegExp(`^${draft.dashboard}/dashboard\\.ya?ml$`).test(f),
        )?.[1].value;
        out.push({
          dashboard: draft.dashboard,
          title:
            own && typeof own === 'object' && !Array.isArray(own) && typeof own.title === 'string'
              ? own.title
              : undefined,
          updatedAt: draft.updatedAt,
          updatedBy: draft.updatedBy,
          files: Object.keys(draft.files).length,
        });
      }
    }
    return out;
  }

  saveDraft(id: string, files: Record<string, DraftFile>, by: string): Draft {
    for (const rel of Object.keys(files)) this.#checkWritable(rel);
    const draft: Draft = {
      dashboard: DraftId.parse(id),
      files,
      updatedAt: Date.now(),
      updatedBy: by,
    };
    const file = this.#draftFile(id);
    mkdirSync(path.dirname(file), { recursive: true });
    // Write then rename, so a crash never leaves half a draft.
    writeFileSync(`${file}.tmp`, JSON.stringify(draft));
    renameSync(`${file}.tmp`, file);
    return draft;
  }

  discardDraft(id: string): void {
    rmSync(this.#draftFile(id), { force: true });
  }

  // ---------- Publishing ----------

  /** Text for each file in the draft (null: remove), checked to read back as the draft says. */
  #texts(draft: Draft): Record<string, string | null> {
    const texts: Record<string, string | null> = {};
    for (const [rel, file] of Object.entries(draft.files)) {
      this.#checkWritable(rel);
      if (file.value === null) {
        texts[rel] = null;
        continue;
      }
      const text = writeRaw(rel, file.value);
      const back = readRaw(text).value;
      if (!isDeepStrictEqual(back, file.value)) {
        throw new EditorError(`Could not write ${rel} faithfully; nothing was published`, 500);
      }
      texts[rel] = text;
    }
    return texts;
  }

  /** Problems the draft adds to the folder, without writing it. */
  check(id: string): Issue[] {
    const draft = this.draft(id);
    if (!draft) return [];
    return this.#newIssues(this.#texts(draft));
  }

  #newIssues(texts: Record<string, string | null>): Issue[] {
    const before = new Set(this.#dashboards.check({}).issues.map(issueKey));
    return this.#dashboards
      .check(texts)
      .issues.filter((i) => i.severity === 'error' && !before.has(issueKey(i)));
  }

  publish(id: string, by: string, options: { force?: boolean } = {}): PublishResult {
    const draft = this.draft(id);
    if (!draft || Object.keys(draft.files).length === 0) return { ok: false, reason: 'empty' };

    const readonly: string[] = [];
    const conflicts: string[] = [];
    for (const [rel, file] of Object.entries(draft.files)) {
      const current = this.readFile(rel);
      if (current && !current.editable && !current.error) readonly.push(rel);
      if ((current?.hash ?? null) !== file.base) conflicts.push(rel);
    }
    if (readonly.length) return { ok: false, reason: 'readonly', files: readonly };
    if (conflicts.length && !options.force)
      return { ok: false, reason: 'conflict', files: conflicts };

    const texts = this.#texts(draft);
    const issues = this.#newIssues(texts);
    if (issues.length) return { ok: false, reason: 'invalid', issues };

    const history = this.#write(texts, { by, dashboard: id });
    this.discardDraft(id);
    this.#dashboards.reload();
    const written = Object.keys(texts).filter((rel) => texts[rel] !== null);
    const removed = Object.keys(texts).filter((rel) => texts[rel] === null);
    this.#log.info(
      `Dashboard ${id} published by ${by}: ${[...written, ...removed.map((r) => `${r} (removed)`)].join(', ')}`,
    );
    return { ok: true, written, removed, history };
  }

  /** Back up the files about to change, then write them. Returns the history entry's id. */
  #write(texts: Record<string, string | null>, about: { by: string; dashboard: string }): string {
    const at = Date.now();
    const id = new Date(at).toISOString().replace(/[:.]/g, '-');
    const dir = path.join(this.#root, HISTORY_DIR, id);
    const entry: HistoryEntry = { id, at, by: about.by, dashboard: about.dashboard, files: {} };
    for (const rel of Object.keys(texts)) {
      const old = this.#readText(rel);
      entry.files[rel] = old !== undefined;
      if (old !== undefined) {
        const target = path.join(dir, rel);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, old);
      }
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'history.json'), JSON.stringify(entry, null, 2));

    for (const [rel, text] of Object.entries(texts)) {
      const abs = this.#abs(rel);
      if (text === null) {
        rmSync(abs, { force: true });
        // Remove the folder too when that leaves it empty (a deleted dashboard).
        try {
          rmdirSync(path.dirname(abs));
        } catch {
          // Not empty, or the folder itself.
        }
      } else {
        mkdirSync(path.dirname(abs), { recursive: true });
        writeFileSync(`${abs}.tmp`, text);
        renameSync(`${abs}.tmp`, abs);
      }
    }
    this.#pruneHistory();
    return id;
  }

  #pruneHistory(): void {
    const entries = this.history();
    for (const old of entries.slice(KEEP_HISTORY)) {
      rmSync(path.join(this.#root, HISTORY_DIR, old.id), { recursive: true, force: true });
    }
  }

  /** Newest first. */
  history(): HistoryEntry[] {
    let names: string[];
    try {
      names = readdirSync(path.join(this.#root, HISTORY_DIR));
    } catch {
      return [];
    }
    const out: HistoryEntry[] = [];
    for (const name of names) {
      try {
        out.push(
          JSON.parse(
            readFileSync(path.join(this.#root, HISTORY_DIR, name, 'history.json'), 'utf8'),
          ) as HistoryEntry,
        );
      } catch {
        // Not a history entry.
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /** The files as they were before a publish, by file (null: it didn't exist). */
  historyFiles(id: string): Record<string, string | null> {
    const entry = this.history().find((h) => h.id === id);
    if (!entry) throw new EditorError('No such version', 404);
    const dir = path.join(this.#root, HISTORY_DIR, id);
    const out: Record<string, string | null> = {};
    for (const [rel, existed] of Object.entries(entry.files)) {
      out[rel] = existed ? readFileSync(path.join(dir, rel), 'utf8') : null;
    }
    return out;
  }

  /**
   * Put the files back as they were before publish `id`. This is itself backed up, so it can be
   * undone the same way. Files written by hand since are overwritten.
   */
  restore(id: string, by: string): { history: string; files: string[] } {
    const texts = this.historyFiles(id);
    const entry = this.history().find((h) => h.id === id)!;
    for (const rel of Object.keys(texts)) this.#checkWritable(rel);
    const history = this.#write(texts, { by, dashboard: entry.dashboard });
    this.#dashboards.reload();
    this.#log.info(`Dashboard files restored to before ${id} by ${by}`);
    return { history, files: Object.keys(texts) };
  }
}
