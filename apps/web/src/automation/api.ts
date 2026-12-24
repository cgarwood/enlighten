/** The automation editor's API: the YAML files, drafts, publishing and history. */
import type { DeviceUse } from '@enlighten/core';
import type { Issue } from '@enlighten/core/dashboard';
import { request } from '../lib/api.ts';

export interface AutomationFile {
  file: string;
  /** Null when there is no such file yet, or any more. */
  hash: string | null;
  /** Keys of what it defines now, e.g. `script.room_off`. */
  items: string[];
  draft?: { updatedAt: number; updatedBy: string };
}

export interface AutomationVersion {
  id: string;
  at: number;
  by: string;
  /** File → whether it existed before that publish. */
  files: Record<string, boolean>;
}

export interface OpenFile {
  file: string;
  text: string | null;
  hash: string | null;
  draft: { base: string | null; text: string; updatedAt: number; updatedBy: string } | null;
  history: AutomationVersion[];
}

export interface RefInfo {
  ref: string;
  id: string;
  name: string;
  capabilities: string[];
}

export type PublishResult =
  | { ok: true; hash: string | null }
  | { ok: false; reason: 'conflict' }
  | { ok: false; reason: 'invalid'; issues: Issue[] }
  | { ok: false; reason: 'running'; names: string[] };

/** An automation or script file as the forms see it. */
export interface FormFile {
  value: unknown;
  migration: { notes: number; dropped: string[]; expanded: boolean };
  /** False when the file says `editor: false`. */
  editable: boolean;
  /** For each line of the text, the path to what it is about. */
  lines: ((string | number)[] | null)[];
}

const BASE = '/api/automation-editor';
const query = (file: string) => `?file=${encodeURIComponent(file)}`;

export const automationApi = {
  files: () => request<AutomationFile[]>('GET', `${BASE}/files`),
  refs: () => request<RefInfo[]>('GET', `${BASE}/refs`),
  open: (file: string) => request<OpenFile>('GET', `${BASE}/file${query(file)}`),
  uses: (file: string) => request<DeviceUse[]>('GET', `${BASE}/uses${query(file)}`),
  /** `saved` is false when the text is what the file says already, so no draft is kept. */
  saveDraft: (file: string, base: string | null, text: string) =>
    request<{ saved: boolean }>('PUT', `${BASE}/draft`, { file, base, text }),
  discardDraft: (file: string) => request<void>('DELETE', `${BASE}/draft${query(file)}`),
  check: (file: string, text: string) =>
    request<{ issues: Issue[] }>('POST', `${BASE}/check`, { file, text }),
  /** Resolves with the result whether or not it published (a refusal is a 409 with a body). */
  async publish(body: {
    file: string;
    base: string | null;
    text: string | null;
    overwrite?: boolean;
    stop?: boolean;
  }): Promise<PublishResult> {
    const response = await fetch(`${BASE}/publish`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    });
    const data = (await response.json()) as PublishResult | { error: string };
    if ('error' in data) throw new Error(data.error);
    return data;
  },
  /** The text as the forms' value; refused (400) when it won't parse. */
  formRead: (file: string, text: string) =>
    request<FormFile>('POST', `${BASE}/form/read`, { file, text }),
  /** The forms' value as text, in the editor's style. */
  formWrite: (file: string, value: unknown) =>
    request<{ text: string; lines: FormFile['lines'] }>('POST', `${BASE}/form/write`, {
      file,
      value,
    }),
  history: () => request<AutomationVersion[]>('GET', `${BASE}/history`),
  oldText: (id: string, file: string) =>
    request<{ text: string }>('GET', `${BASE}/history/${encodeURIComponent(id)}${query(file)}`),
};

export const LOCK_FILE = 'service-lock.yaml';

export const editLink = (
  file: string,
  more: { line?: number | undefined; version?: string } = {},
) => ({
  path: '/admin/automations/edit',
  query: {
    file,
    ...(more.line ? { line: String(more.line) } : {}),
    ...(more.version ? { version: more.version } : {}),
  },
});

/** What a new file starts with: something that loads, and shows the shape. */
export function template(file: string, title: string): string {
  const alias = `alias: ${JSON.stringify(title)}\n`;
  if (file.startsWith('automations/')) {
    return `${alias}triggers:
  - trigger: time
    at: '09:00'
    weekday: [sun]
conditions: []
actions:
  - delay: 1s
`;
  }
  if (file.startsWith('scripts/')) return `${alias}sequence:\n  - delay: 1s\n`;
  if (file.startsWith('scenes/')) return `name: ${JSON.stringify(title)}\nentities: {}\n`;
  if (file.startsWith('checklists/')) {
    return `${alias}sections:
  - title: First
    items:
      - id: first
        title: Something to do
`;
  }
  return '# Panels the service lock applies to, by name, or `all`.\npanels: all\n\n# Entities they may still control.\nallow: []\n';
}
