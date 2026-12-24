/** The dashboard editor's API: the files it edits, drafts, publishing and history. */
import type { Issue, RawValue } from '@enlighten/core/dashboard';
import { request } from '../lib/api.ts';

export interface Migration {
  notes: number;
  dropped: string[];
  expanded: boolean;
}

export interface WorkspaceFile {
  value: RawValue | null;
  hash: string;
  kind: 'dashboard' | 'theme' | 'template' | 'page' | 'widget' | 'other';
  editable: boolean;
  migration: Migration;
  error?: string;
}

export interface DraftSummary {
  dashboard: string;
  title?: string;
  updatedAt: number;
  updatedBy: string;
  files: number;
}

export interface Workspace {
  files: Record<string, WorkspaceFile>;
  dashboards: Record<string, string>;
  assets: string[];
  context: {
    site: string;
    room: string;
    devices: Record<string, string>;
    aliases: Record<string, string>;
  };
  help: { id: string; title: string; category?: string; pages: string[]; html: string }[];
  drafts: DraftSummary[];
}

export interface DraftFile {
  base: string | null;
  value: RawValue | null;
}

export interface Draft {
  dashboard: string;
  files: Record<string, DraftFile>;
  updatedAt: number;
  updatedBy: string;
}

export type PublishResult =
  | { ok: true; written: string[]; removed: string[]; history: string }
  | { ok: false; reason: 'conflict' | 'readonly'; files: string[] }
  | { ok: false; reason: 'invalid'; issues: Issue[] }
  | { ok: false; reason: 'empty' };

export interface HistoryEntry {
  id: string;
  at: number;
  by: string;
  dashboard: string;
  files: Record<string, boolean>;
}

export interface EntityInfo {
  id: string;
  key: string;
  /** The friendly name an admin gave it, else the driver's. */
  name: string;
  /** The driver's name, when a friendly name replaces it. */
  driverName?: string;
  /** Its room (its own, else its device's), and its zone within it. */
  room?: { id: string; name: string };
  zone?: { id: string; name: string };
  device: string;
  deviceLabel: string;
  capabilities: string[];
}

const enc = encodeURIComponent;

export const editorApi = {
  workspace: () => request<Workspace>('GET', '/api/editor/workspace'),
  entities: () => request<EntityInfo[]>('GET', '/api/editor/entities'),
  draft: (id: string) => request<Draft | null>('GET', `/api/editor/drafts/${enc(id)}`),
  saveDraft: (id: string, files: Record<string, DraftFile>) =>
    request<{ updatedAt: number }>('PUT', `/api/editor/drafts/${enc(id)}`, { files }),
  discardDraft: (id: string) => request<void>('DELETE', `/api/editor/drafts/${enc(id)}`),
  check: (id: string) => request<{ issues: Issue[] }>('GET', `/api/editor/drafts/${enc(id)}/check`),
  /** Resolves with the result whether or not it published (a refusal is a 409 with a body). */
  async publish(id: string, force = false): Promise<PublishResult> {
    const response = await fetch(`/api/editor/drafts/${enc(id)}/publish`, {
      method: 'POST',
      body: JSON.stringify({ force }),
      headers: { 'content-type': 'application/json' },
    });
    const data = (await response.json()) as PublishResult | { error: string };
    if ('error' in data) throw new Error(data.error);
    return data;
  },
  history: () => request<HistoryEntry[]>('GET', '/api/editor/history'),
  restore: (id: string) =>
    request<{ history: string; files: string[] }>('POST', `/api/editor/history/${enc(id)}/restore`),
  /** YAML text for a value, in the style the editor writes files. */
  writeYaml: (value: unknown, file?: string) =>
    request<{ text: string }>('POST', '/api/editor/yaml/write', { value, file }),
  readYaml: (text: string) =>
    request<{ value: RawValue }>('POST', '/api/editor/yaml/read', { text }),
};
