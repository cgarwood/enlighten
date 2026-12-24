/**
 * Editing automations, scripts, scenes, checklists and the service lock's rules from the admin
 * page.
 *
 * It edits the files' **text**, so comments and layout stay as typed. As with dashboards, changes
 * stay in a draft (`.drafts/automations/`) that changes nothing until **publish**, which refuses
 * a file with errors or one that changed on disk since, and keeps what it replaced in
 * `.history/automations/`.
 */
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Issue, RawValue } from '@enlighten/core/dashboard';
import { EditorError } from '../dashboards/editor.ts';
import { FileHistory, writeSafely, type HistoryBase } from '../dashboards/history.ts';
import { hashText, type Migration, type Path } from '../dashboards/raw.ts';
import type { Logger } from '../logger.ts';
import { linePaths, readAutomation, writeAutomation } from './raw.ts';
import { LOCK_FILE, type AutomationService } from './service.ts';

const DRAFTS_DIR = path.join('.drafts', 'automations');
const HISTORY_DIR = path.join('.history', 'automations');
const FOLDERS = ['automations', 'scripts', 'scenes', 'checklists'];

const Text = z.string().max(200_000);
export const AutomationDraftBody = z.object({
  file: z.string(),
  /** The file's hash when the draft began; null if it didn't exist. */
  base: z.string().nullable(),
  text: Text,
});
export const AutomationPublishBody = z.object({
  file: z.string(),
  base: z.string().nullable(),
  /** Null removes the file. */
  text: Text.nullable(),
  /** Replace the file though it changed on disk. */
  overwrite: z.boolean().optional(),
  /** Go ahead though it stops something that is running. */
  stop: z.boolean().optional(),
});
export type AutomationPublish = z.infer<typeof AutomationPublishBody>;

export interface AutomationDraft {
  file: string;
  base: string | null;
  text: string;
  updatedAt: number;
  updatedBy: string;
}

export interface AutomationFile {
  file: string;
  /** Null when there is no such file (a new one, or one that was deleted). */
  hash: string | null;
  /** Ids of what it defines now. */
  items: string[];
  draft?: { updatedAt: number; updatedBy: string } | undefined;
}

export const FormReadBody = z.object({ file: z.string(), text: Text });
export const FormWriteBody = z.object({ file: z.string(), value: z.unknown() });

/** A file as the forms see it. */
export interface FormFile {
  value: RawValue;
  migration: Migration;
  /** False when the file says `editor: false`: the forms leave it alone. */
  editable: boolean;
  /** For each line of the text, the path to what it is about, to put problems by their field. */
  lines: (Path | null)[];
}

export type AutomationPublishResult =
  | { ok: true; hash: string | null }
  | { ok: false; reason: 'conflict' }
  | { ok: false; reason: 'invalid'; issues: Issue[] }
  | { ok: false; reason: 'running'; names: string[] };

const issueKey = (i: Issue) => [i.severity, i.file, i.line, i.message].join('|');
const unix = (text: string) => text.replace(/\r\n/g, '\n');

export class AutomationEditor {
  readonly #root: string;
  readonly #service: AutomationService;
  readonly #history: FileHistory;
  readonly #log: Logger;

  constructor(options: { automations: AutomationService; log: Logger }) {
    this.#service = options.automations;
    this.#root = options.automations.root;
    this.#history = new FileHistory(this.#root, HISTORY_DIR);
    this.#log = options.log;
  }

  /** Only YAML in the automation folders, and the service lock's rules. */
  #allowed(file: string): boolean {
    if (file === LOCK_FILE) return true;
    const parts = file.split('/');
    return (
      parts.length > 1 &&
      FOLDERS.includes(parts[0]!) &&
      /\.ya?ml$/.test(file) &&
      // No hidden files, no `..`, nothing Windows reads as a drive, stream or folder.
      parts.every((p) => /^[^.\\/:*?"<>|\p{Cc}][^\\/:*?"<>|\p{Cc}]*$/u.test(p) && !/[. ]$/.test(p))
    );
  }

  #check(file: string): string {
    if (!this.#allowed(file)) throw new EditorError(`The editor can't open ${file}`);
    return path.join(this.#root, file);
  }

  #read(file: string): string | null {
    try {
      return readFileSync(this.#check(file), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  /** Every file there is or that a draft would add, pieces for `!include` too. */
  files(): AutomationFile[] {
    const names = new Set<string>([LOCK_FILE]);
    const { fs } = this.#service;
    const visit = (dir: string) => {
      for (const name of fs.list(dir)) {
        const rel = `${dir}/${name}`;
        if (fs.isDir(rel)) visit(rel);
        else if (this.#allowed(rel)) names.add(rel);
      }
    };
    FOLDERS.forEach(visit);
    const drafts = new Map(this.#drafts().map((d) => [d.file, d]));
    for (const file of drafts.keys()) names.add(file);
    const items = this.#service.list();
    return [...names].sort().map((file) => {
      const text = this.#read(file);
      const draft = drafts.get(file);
      return {
        file,
        hash: text === null ? null : hashText(text),
        items: items.filter((i) => i.file === file).map((i) => i.key),
        ...(draft ? { draft: { updatedAt: draft.updatedAt, updatedBy: draft.updatedBy } } : {}),
      };
    });
  }

  open(file: string): {
    file: string;
    text: string | null;
    hash: string | null;
    draft: AutomationDraft | null;
    history: HistoryBase[];
  } {
    const text = this.#read(file);
    return {
      file,
      text: text === null ? null : unix(text),
      hash: text === null ? null : hashText(text),
      draft: this.draft(file) ?? null,
      history: this.history().filter((h) => Object.hasOwn(h.files, file)),
    };
  }

  // ---------- Drafts ----------

  #draftFile(file: string): string {
    this.#check(file);
    return path.join(this.#root, DRAFTS_DIR, `${encodeURIComponent(file)}.json`);
  }

  draft(file: string): AutomationDraft | undefined {
    try {
      return JSON.parse(readFileSync(this.#draftFile(file), 'utf8')) as AutomationDraft;
    } catch (error) {
      if (error instanceof EditorError) throw error;
      return undefined;
    }
  }

  #drafts(): AutomationDraft[] {
    let names: string[];
    try {
      names = readdirSync(path.join(this.#root, DRAFTS_DIR));
    } catch {
      return [];
    }
    return names.flatMap((name) => {
      if (!name.endsWith('.json')) return [];
      try {
        return this.draft(decodeURIComponent(name.slice(0, -5))) ?? [];
      } catch {
        return []; // Not one of ours.
      }
    });
  }

  /** Keep a draft; one that says what the file already does is dropped instead. */
  saveDraft(
    { file, base, text }: z.infer<typeof AutomationDraftBody>,
    by: string,
  ): AutomationDraft | null {
    const target = this.#draftFile(file);
    const current = this.#read(file);
    if (current !== null && unix(current) === unix(text)) {
      this.discardDraft(file);
      return null;
    }
    const draft = { file, base, text: unix(text), updatedAt: Date.now(), updatedBy: by };
    writeSafely(target, JSON.stringify(draft));
    return draft;
  }

  discardDraft(file: string): void {
    rmSync(this.#draftFile(file), { force: true });
  }

  // ---------- Forms ----------
  //
  // The draft stays text, so the YAML editor and the forms share it: the forms read the text
  // into a value, and write the value back as text in the editor's own style.

  #formFile(file: string): void {
    this.#check(file);
    if (!/^(automations|scripts)\//.test(file)) {
      throw new EditorError('Only automations and scripts have forms; edit this file as YAML');
    }
  }

  readForm(file: string, text: string): FormFile {
    this.#formFile(file);
    let read: ReturnType<typeof readAutomation>;
    try {
      read = readAutomation(text);
    } catch (error) {
      throw new EditorError(error instanceof Error ? error.message : String(error));
    }
    return { ...read, lines: linePaths(text) };
  }

  writeForm(file: string, value: unknown): { text: string; lines: (Path | null)[] } {
    this.#formFile(file);
    const text = writeAutomation(value as RawValue);
    return { text, lines: linePaths(text) };
  }

  // ---------- Publishing ----------

  /** What is wrong with the file as `text` would make it, and errors it would cause elsewhere. */
  check(file: string, text: string | null): Issue[] {
    this.#check(file);
    return this.#examine(file, text).issues;
  }

  #examine(file: string, text: string | null) {
    const before = new Set(this.#service.check({}).issues.map(issueKey));
    const after = this.#service.check({ [file]: text }, file);
    const issues = after.issues.filter(
      (i) => i.file === file || (i.severity === 'error' && !before.has(issueKey(i))),
    );
    return { issues, stops: after.stops };
  }

  publish({ file, base, text, overwrite, stop }: AutomationPublish, by: string) {
    const current = this.#read(file);
    const refuse = (result: AutomationPublishResult) => result;
    if (!overwrite && (current === null ? null : hashText(current)) !== base) {
      return refuse({ ok: false, reason: 'conflict' });
    }
    let out = text;
    if (out !== null) {
      out = unix(out);
      if (!out.endsWith('\n')) out += '\n';
    }
    const { issues, stops } = this.#examine(file, out);
    if (issues.some((i) => i.severity === 'error')) {
      return refuse({ ok: false, reason: 'invalid', issues });
    }
    if (stops.length > 0 && !stop) return refuse({ ok: false, reason: 'running', names: stops });

    // Keep the file's own line endings.
    if (out !== null && current?.includes('\r\n')) out = out.replace(/\n/g, '\r\n');
    this.#history.write({ [file]: out }, by, {});
    this.discardDraft(file);
    this.#service.reload();
    this.#log.info(`${file} ${out === null ? 'deleted' : 'published'} by ${by}`);
    return refuse({ ok: true, hash: out === null ? null : hashText(out) });
  }

  // ---------- History ----------

  history(): HistoryBase[] {
    return this.#history.list();
  }

  /** A file's text before a publish. */
  oldText(id: string, file: string): string {
    this.#check(file);
    const text = this.#history.files(id)?.[file];
    if (typeof text !== 'string') throw new EditorError('No such version', 404);
    return unix(text);
  }
}
