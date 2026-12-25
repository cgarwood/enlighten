<script setup lang="ts">
/**
 * Dashboards: open one in the visual editor, make, copy or delete one, roll back a publish, and
 * every problem the server found in the files, with the file and line. Refreshes when the
 * files change.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import type { Issue, RawValue } from '@enlighten/core/dashboard';
import AppDialog from '../components/ui/AppDialog.vue';
import { editorApi, type DraftSummary, type HistoryEntry, type Workspace } from '../editor/api.ts';
import { api } from '../lib/api.ts';
import { live } from '../lib/live.ts';

const router = useRouter();
const workspace = ref<Workspace>();
const history = ref<HistoryEntry[]>([]);
const issues = ref<Issue[]>([]);
const error = ref<string>();

async function load() {
  try {
    const [ws, h, result] = await Promise.all([
      editorApi.workspace(),
      editorApi.history(),
      api.dashboardIssues(),
    ]);
    workspace.value = ws;
    history.value = h;
    issues.value = result.issues;
    error.value = undefined;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(load);
watch(() => live.dashboardsVersion, load);

type RawMap = Record<string, RawValue>;
const isMap = (v: unknown): v is RawMap => typeof v === 'object' && v !== null && !Array.isArray(v);

const drafts = computed(
  () => new Map((workspace.value?.drafts ?? []).map((d) => [d.dashboard, d])),
);
const dashboards = computed(() => {
  const ws = workspace.value;
  if (!ws) return [];
  const list = Object.entries(ws.dashboards).map(([id, file]) => {
    const f = ws.files[file];
    const value = f?.value;
    return {
      id,
      file,
      title: isMap(value) && typeof value.title === 'string' ? value.title : id,
      editable: f?.editable ?? false,
      draft: drafts.value.get(id),
      published: true,
    };
  });
  // Drafts of dashboards not published yet.
  for (const d of ws.drafts) {
    if (ws.dashboards[d.dashboard]) continue;
    list.push({
      id: d.dashboard,
      file: '',
      title: d.title ?? d.dashboard,
      editable: true,
      draft: d,
      published: false,
    });
  }
  return list.sort((a, b) => a.title.localeCompare(b.title));
});

const draftText = (d: DraftSummary) =>
  `Draft by ${d.updatedBy}, ${new Date(d.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;

// ---------- New / duplicate / delete ----------

const creating = ref<{ from?: string | undefined; title: string; id: string }>();
const createError = ref<string>();
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

function startCreate(from?: string) {
  const source = from ? dashboards.value.find((d) => d.id === from) : undefined;
  const title = source ? `${source.title} copy` : '';
  creating.value = { from, title, id: slug(title) };
  createError.value = undefined;
}

async function create() {
  const c = creating.value;
  if (!c) return;
  const id = c.id || slug(c.title);
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id))
    return (createError.value = 'Use lowercase letters, digits and -');
  if (
    workspace.value?.dashboards[id] ||
    drafts.value.has(id) ||
    workspace.value?.files[`${id}/dashboard.yaml`]
  ) {
    return (createError.value = 'A dashboard with that id already exists');
  }
  let value: RawValue;
  if (c.from) {
    const source = workspace.value!.files[workspace.value!.dashboards[c.from]!]!.value;
    value = { ...(source as RawMap), title: c.title || id };
    delete (value as RawMap).editor;
  } else {
    value = {
      title: c.title || id,
      access: { panels: 'all', technicians: 'all' },
      pages: [{ id: 'main', title: 'Main', icon: 'home', columns: 12, rows: 4, widgets: [] }],
    };
  }
  try {
    await editorApi.saveDraft(id, { [`${id}/dashboard.yaml`]: { base: null, value } });
    creating.value = undefined;
    await router.push(`/edit/${id}`);
  } catch (e) {
    createError.value = e instanceof Error ? e.message : String(e);
  }
}

const deleting = ref<{ id: string; title: string; file: string }>();
const deleteError = ref<string>();
async function remove() {
  const d = deleting.value;
  if (!d) return;
  try {
    if (!d.file) {
      await editorApi.discardDraft(d.id);
    } else {
      const base = workspace.value!.files[d.file]!.hash;
      await editorApi.saveDraft(d.id, { [d.file]: { base, value: null } });
      const result = await editorApi.publish(d.id);
      if (!result.ok) {
        deleteError.value =
          result.reason === 'invalid'
            ? result.issues.map((i) => i.message).join('; ')
            : result.reason === 'conflict' || result.reason === 'readonly'
              ? `Can't remove ${result.files.join(', ')} (${result.reason})`
              : 'Nothing to remove';
        return;
      }
    }
    deleting.value = undefined;
    await load();
  } catch (e) {
    deleteError.value = e instanceof Error ? e.message : String(e);
  }
}

// ---------- History ----------

const restoring = ref<HistoryEntry>();
async function restore() {
  const h = restoring.value;
  if (!h) return;
  await editorApi.restore(h.id);
  restoring.value = undefined;
  await load();
}

const errors = computed(() => issues.value.filter((i) => i.severity === 'error').length);
const where = (issue: Issue) =>
  [issue.file && `${issue.file}${issue.line ? `:${issue.line}` : ''}`, issue.path]
    .filter(Boolean)
    .join(' · ');
</script>

<template>
  <main class="mx-auto w-full max-w-4xl space-y-8 p-6">
    <section>
      <div class="mb-1 flex items-center justify-between">
        <h1 class="text-xl font-semibold">Dashboards</h1>
        <button
          type="button"
          class="rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-ink-950"
          @click="startCreate()"
        >
          New dashboard
        </button>
      </div>
      <p class="mb-4 text-sm text-ink-400">
        Changes made in the visual editor are a draft until you publish them. Then open panels
        update by themselves.
      </p>
      <p v-if="error" class="text-live">{{ error }}</p>
      <p v-if="workspace && !dashboards.length" class="text-sm text-ink-400">No dashboards yet.</p>
      <ul class="space-y-2">
        <li
          v-for="d in dashboards"
          :key="d.id"
          class="flex flex-wrap items-center gap-3 rounded-xl border border-ink-700 bg-ink-850 px-4 py-3"
        >
          <div class="min-w-0 flex-1">
            <div class="font-semibold">
              {{ d.title }}
              <span class="ml-1 font-mono text-xs font-normal text-ink-400">{{ d.id }}</span>
            </div>
            <div v-if="d.draft" class="text-xs text-pending">
              {{ d.published ? draftText(d.draft) : `New, not published · ${draftText(d.draft)}` }}
            </div>
            <div v-if="!d.editable" class="text-xs text-ink-400">
              Kept by hand on the server, so it can only be viewed here
            </div>
          </div>
          <RouterLink
            v-if="d.published"
            :to="`/d/${d.id}`"
            class="rounded-lg border border-ink-700 px-3 py-1.5 text-sm hover:border-ink-600"
          >
            Open
          </RouterLink>
          <RouterLink
            :to="`/edit/${d.id}`"
            class="rounded-lg border border-ink-700 px-3 py-1.5 text-sm hover:border-ink-600"
          >
            {{ d.editable ? 'Edit' : 'View' }}
          </RouterLink>
          <button
            v-if="d.published"
            type="button"
            class="rounded-lg border border-ink-700 px-3 py-1.5 text-sm hover:border-ink-600"
            @click="startCreate(d.id)"
          >
            Duplicate
          </button>
          <button
            v-if="d.editable"
            type="button"
            class="rounded-lg border border-ink-700 px-3 py-1.5 text-sm text-live hover:border-ink-600"
            @click="((deleting = d), (deleteError = undefined))"
          >
            {{ d.published ? 'Delete' : 'Discard' }}
          </button>
        </li>
      </ul>
    </section>

    <section>
      <h2 class="mb-3 text-lg font-semibold">
        Problems
        <span class="text-sm font-normal text-ink-400">
          {{
            issues.length
              ? `${errors} error${errors === 1 ? '' : 's'}, ${issues.length - errors} warning${issues.length - errors === 1 ? '' : 's'}`
              : 'none'
          }}
        </span>
      </h2>
      <ul class="space-y-2">
        <li
          v-for="(issue, i) in issues"
          :key="i"
          class="rounded-lg border px-4 py-3"
          :class="
            issue.severity === 'error'
              ? 'border-live/50 bg-live/10'
              : 'border-pending/40 bg-pending/10'
          "
        >
          <div class="font-mono text-xs text-ink-300">
            {{ issue.dashboard ? `${issue.dashboard} · ` : '' }}{{ where(issue) }}
          </div>
          <div>{{ issue.message }}</div>
        </li>
      </ul>
    </section>

    <section>
      <h2 class="mb-1 text-lg font-semibold">History</h2>
      <p class="mb-3 text-sm text-ink-400">
        Each publish keeps the files it replaced. Rolling back puts them back (and is kept too, so
        it can be undone).
      </p>
      <p v-if="!history.length" class="text-sm text-ink-400">
        Nothing published from the editor yet.
      </p>
      <ul class="space-y-1.5">
        <li
          v-for="h in history.slice(0, 20)"
          :key="h.id"
          class="flex items-center gap-3 rounded-lg border border-ink-700 px-4 py-2 text-sm"
        >
          <div class="min-w-0 flex-1">
            <div>
              {{ new Date(h.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) }}
              · {{ h.dashboard }} · {{ h.by }}
            </div>
            <div class="truncate font-mono text-xs text-ink-400">
              {{ Object.keys(h.files).join(', ') }}
            </div>
          </div>
          <button
            type="button"
            class="rounded-lg border border-ink-700 px-3 py-1 text-sm hover:border-ink-600"
            @click="restoring = h"
          >
            Roll back
          </button>
        </li>
      </ul>
    </section>

    <AppDialog
      v-if="creating"
      :open="true"
      :title="creating.from ? 'Duplicate dashboard' : 'New dashboard'"
      @update:open="(o) => !o && (creating = undefined)"
    >
      <form class="space-y-3" @submit.prevent="create">
        <label class="block">
          <span class="mb-1 block text-sm text-ink-300">Title</span>
          <input
            v-model="creating.title"
            class="w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2"
            @input="creating.id = slug(creating.title)"
          />
        </label>
        <label class="block">
          <span class="mb-1 block text-sm text-ink-300">Id (its folder name)</span>
          <input
            v-model="creating.id"
            class="w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 font-mono"
          />
        </label>
        <p v-if="createError" class="text-sm text-live">{{ createError }}</p>
        <p class="text-xs text-ink-400">
          It opens in the editor as a draft; panels see it once it is published.
        </p>
        <div class="flex justify-end gap-2">
          <button
            type="button"
            class="rounded-lg border border-ink-700 px-3 py-1.5"
            @click="creating = undefined"
          >
            Cancel
          </button>
          <button type="submit" class="rounded-lg bg-accent px-3 py-1.5 font-semibold text-ink-950">
            Create
          </button>
        </div>
      </form>
    </AppDialog>

    <AppDialog
      v-if="deleting"
      :open="true"
      :title="deleting.file ? `Delete ${deleting.title}?` : `Discard ${deleting.title}?`"
      @update:open="(o) => !o && (deleting = undefined)"
    >
      <p class="text-sm text-ink-300">
        <template v-if="deleting.file">
          Removes <span class="font-mono">{{ deleting.file }}</span>. Panels showing it lose it at
          once. It can be brought back from History.
        </template>
        <template v-else>This dashboard was never published; its draft is thrown away.</template>
      </p>
      <p v-if="deleteError" class="mt-2 text-sm text-live">{{ deleteError }}</p>
      <div class="mt-4 flex justify-end gap-2">
        <button
          type="button"
          class="rounded-lg border border-ink-700 px-3 py-1.5"
          @click="deleting = undefined"
        >
          Cancel
        </button>
        <button
          type="button"
          class="rounded-lg bg-live px-3 py-1.5 font-semibold text-white"
          @click="remove"
        >
          {{ deleting.file ? 'Delete' : 'Discard' }}
        </button>
      </div>
    </AppDialog>

    <AppDialog
      v-if="restoring"
      :open="true"
      title="Roll back?"
      @update:open="(o) => !o && (restoring = undefined)"
    >
      <p class="text-sm text-ink-300">
        Puts back {{ Object.keys(restoring.files).join(', ') }} as they were before
        {{ new Date(restoring.at).toLocaleString() }}. Anything changed in those files since is
        replaced (and kept in History).
      </p>
      <div class="mt-4 flex justify-end gap-2">
        <button
          type="button"
          class="rounded-lg border border-ink-700 px-3 py-1.5"
          @click="restoring = undefined"
        >
          Cancel
        </button>
        <button
          type="button"
          class="rounded-lg bg-accent px-3 py-1.5 font-semibold text-ink-950"
          @click="restore"
        >
          Roll back
        </button>
      </div>
    </AppDialog>
  </main>
</template>
