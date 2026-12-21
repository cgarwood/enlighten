<script setup lang="ts">
/**
 * The visual dashboard editor: the outline, palette, settings and theme on the left, the live
 * dashboard in a device frame in the middle, the property sheet on the right. Changes go to a
 * draft that only the editor sees until Publish.
 */
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { Breakpoint } from '@enlighten/core/dashboard';
import AppDialog from '../components/ui/AppDialog.vue';
import { subscribe } from '../lib/live.ts';
import { EDITOR } from './context.ts';
import EditorCanvas from './EditorCanvas.vue';
import NameDialog from './NameDialog.vue';
import PropertySheet from './PropertySheet.vue';
import OutlinePanel from './OutlinePanel.vue';
import PalettePanel from './PalettePanel.vue';
import PublishDialog from './PublishDialog.vue';
import SettingsPanel from './SettingsPanel.vue';
import ThemePanel from './ThemePanel.vue';
import { createEditor, FRAMES } from './store.ts';
import './editor.css';

const route = useRoute();
const router = useRouter();
const id = computed(() => String(route.params.dashboard));
const editor = createEditor(id);
provide(EDITOR, editor);

onMounted(() => void editor.load());
watch(id, () => void editor.load());
// Live state for every entity the dashboard names, so the canvas shows real values.
watch(
  () => editor.dashboard.value?.entities,
  (entities) => entities && subscribe(entities),
  { immediate: true },
);

const tab = ref<'outline' | 'add' | 'settings' | 'theme'>('outline');
const showProblems = ref(false);
const publishing = ref(false);
const discarding = ref(false);

const errors = computed(() => editor.issues.value.filter((i) => i.severity === 'error'));
const changes = computed(() => editor.changedFiles.value.length);
const saveText = computed(() => {
  if (!changes.value) return 'No changes';
  switch (editor.saveState.value) {
    case 'pending':
    case 'saving':
      return 'Saving draft…';
    case 'error':
      return `Draft not saved: ${editor.saveError.value}`;
    default:
      return `Draft saved · ${changes.value} file${changes.value === 1 ? '' : 's'} changed`;
  }
});

function setBreakpoint(bp: Breakpoint) {
  editor.breakpoint.value = bp;
}

async function discard() {
  discarding.value = false;
  await editor.discard();
}

async function published() {
  editor.notice.value = { kind: 'info', text: 'Published. Panels show the new version now.' };
  await editor.load();
}

/** Asking for a name: to make the selection a shared piece, or a template. */
const naming = ref<'shared' | 'template'>();
const namingKey = ref<string>();
function askName(kind: 'shared' | 'template') {
  namingKey.value = editor.selected.value;
  naming.value = kind;
}
function named(name: string) {
  const key = namingKey.value;
  if (!key) return;
  if (naming.value === 'shared') void editor.makeShared(key, name);
  else void editor.saveAsTemplate(key, name);
}
const selectedIsWidget = computed(() => {
  const v = editor.selection.value?.value as { type?: unknown } | undefined;
  return typeof v?.type === 'string';
});
const selectedIsItem = computed(() => {
  const key = editor.selected.value;
  return !!key && !key.startsWith('templates/');
});

// ---------- Keyboard ----------

function onKey(event: KeyboardEvent) {
  const target = event.target as HTMLElement;
  if (target.closest('input, textarea, select, [contenteditable]')) return;
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    if (event.shiftKey) editor.redo();
    else editor.undo();
  } else if (mod && event.key.toLowerCase() === 'y') {
    event.preventDefault();
    editor.redo();
  } else if (mod && event.key.toLowerCase() === 'd' && editor.selected.value) {
    event.preventDefault();
    void editor.duplicate(editor.selected.value);
  } else if ((event.key === 'Delete' || event.key === 'Backspace') && editor.selected.value) {
    event.preventDefault();
    void editor.remove(editor.selected.value);
  } else if (event.key === 'Escape') {
    editor.selected.value = undefined;
  }
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

// Leaving with an unsaved draft: save it first.
onBeforeUnmount(() => void editor.save());

let noticeTimer: number | undefined;
watch(
  () => editor.notice.value,
  (n) => {
    window.clearTimeout(noticeTimer);
    if (n) noticeTimer = window.setTimeout(() => (editor.notice.value = undefined), 6000);
  },
);
</script>

<template>
  <div class="flex h-dvh flex-col bg-ink-950 text-ink-100">
    <!-- Top bar -->
    <header class="flex items-center gap-3 border-b border-ink-800 px-3 py-2">
      <button type="button" class="ed-btn small" @click="router.push('/admin/dashboards')">
        ← Dashboards
      </button>
      <div class="min-w-0">
        <div class="truncate font-semibold">{{ editor.dashboard.value?.title ?? id }}</div>
        <div
          class="truncate text-[11px]"
          :class="editor.saveState.value === 'error' ? 'text-live' : 'text-ink-400'"
        >
          {{ saveText }}
        </div>
      </div>
      <div class="flex-1" />
      <div class="ed-seg">
        <button
          v-for="(f, bp) in FRAMES"
          :key="bp"
          type="button"
          :class="{ on: editor.breakpoint.value === bp }"
          @click="setBreakpoint(bp)"
        >
          {{ f.label }}
        </button>
      </div>
      <div class="flex gap-1">
        <button
          type="button"
          class="ed-btn small"
          :disabled="!editor.undoCount.value"
          title="Undo (Ctrl+Z)"
          @click="editor.undo()"
        >
          ↶
        </button>
        <button
          type="button"
          class="ed-btn small"
          :disabled="!editor.redoCount.value"
          title="Redo (Ctrl+Shift+Z)"
          @click="editor.redo()"
        >
          ↷
        </button>
      </div>
      <button
        type="button"
        class="ed-btn small"
        :class="{ '!border-live/60 !text-live': errors.length }"
        @click="showProblems = !showProblems"
      >
        {{
          errors.length ? `${errors.length} error${errors.length === 1 ? '' : 's'}` : 'No errors'
        }}
        <template v-if="editor.issues.value.length - errors.length">
          · {{ editor.issues.value.length - errors.length }} warnings</template
        >
      </button>
      <a
        v-if="editor.workspace.value?.dashboards[id]"
        class="ed-btn small"
        :href="`/d/${id}`"
        target="_blank"
        title="The published dashboard, as panels see it"
      >
        Open live ↗
      </a>
      <button type="button" class="ed-btn" :disabled="!changes" @click="discarding = true">
        Discard
      </button>
      <button type="button" class="ed-btn primary" :disabled="!changes" @click="publishing = true">
        Publish
      </button>
    </header>

    <div v-if="editor.loadError.value" class="p-6 text-live">{{ editor.loadError.value }}</div>
    <div v-else-if="!editor.workspace.value" class="grid flex-1 place-items-center text-ink-400">
      Loading…
    </div>
    <div v-else class="flex min-h-0 flex-1">
      <!-- Left -->
      <aside class="flex w-72 shrink-0 flex-col border-r border-ink-800">
        <nav class="flex border-b border-ink-800 text-xs">
          <button
            v-for="t in [
              ['outline', 'Outline'],
              ['add', 'Add'],
              ['settings', 'Settings'],
              ['theme', 'Theme'],
            ] as const"
            :key="t[0]"
            type="button"
            class="flex-1 py-2"
            :class="
              tab === t[0]
                ? 'border-b-2 border-accent text-white'
                : 'text-ink-400 hover:text-ink-100'
            "
            @click="tab = t[0]"
          >
            {{ t[1] }}
          </button>
        </nav>
        <div class="min-h-0 flex-1 overflow-y-auto">
          <OutlinePanel v-if="tab === 'outline'" />
          <PalettePanel v-else-if="tab === 'add'" />
          <SettingsPanel v-else-if="tab === 'settings'" />
          <ThemePanel v-else />
        </div>
      </aside>

      <!-- Canvas -->
      <section class="flex min-w-0 flex-1 flex-col">
        <div
          v-if="editor.staleFiles.value.length"
          class="border-b border-pending/40 bg-pending/10 px-4 py-1.5 text-xs"
        >
          Changed on disk since this draft started: {{ editor.staleFiles.value.join(', ') }}.
          Publishing will ask before replacing them.
        </div>
        <div class="relative min-h-0 flex-1">
          <EditorCanvas />
        </div>
        <div
          v-if="showProblems"
          class="max-h-56 overflow-y-auto border-t border-ink-800 bg-ink-900 p-3 text-xs"
        >
          <p v-if="!editor.issues.value.length" class="text-ink-400">No problems.</p>
          <ul class="space-y-1">
            <li
              v-for="(issue, i) in editor.issues.value"
              :key="i"
              :class="issue.severity === 'error' ? 'text-live' : 'text-pending'"
            >
              <span class="font-mono text-ink-300">{{
                [issue.file, issue.path].filter(Boolean).join(' · ')
              }}</span>
              {{ issue.message }}
            </li>
          </ul>
        </div>
      </section>

      <!-- Right -->
      <aside class="w-[22rem] shrink-0 overflow-y-auto border-l border-ink-800">
        <PropertySheet :key="editor.revision.value" />
        <div v-if="selectedIsItem" class="space-y-3 px-4 pb-6">
          <div>
            <button type="button" class="ed-btn small" @click="askName('shared')">
              Make shared…
            </button>
            <p class="ed-hint">
              Moves it into its own file under shared/, so other dashboards can include it.
            </p>
          </div>
          <div v-if="selectedIsWidget">
            <button type="button" class="ed-btn small" @click="askName('template')">
              Save as template…
            </button>
            <p class="ed-hint">
              Its settings become a template others can add from the Add tab; this one becomes a use
              of it.
            </p>
          </div>
        </div>
      </aside>
    </div>

    <!-- Shared file: this dashboard or everywhere? -->
    <AppDialog
      v-if="editor.sharedQuestion.value"
      :open="true"
      title="This is shared"
      :description="`It comes from ${editor.sharedQuestion.value.file}, which ${editor.sharedQuestion.value.usedBy.join(', ')} also show${editor.sharedQuestion.value.usedBy.length === 1 ? 's' : ''}.`"
      @update:open="(o) => !o && editor.sharedQuestion.value?.answer('cancel')"
    >
      <div class="space-y-2">
        <button
          type="button"
          class="ed-btn w-full justify-center"
          @click="editor.sharedQuestion.value.answer('here')"
        >
          Change it for this dashboard only
        </button>
        <p class="ed-hint">Copies it into this dashboard; the others keep the shared version.</p>
        <button
          type="button"
          class="ed-btn primary w-full justify-center"
          @click="editor.sharedQuestion.value.answer('everywhere')"
        >
          Change it everywhere
        </button>
        <p class="ed-hint">
          Edits the shared file. You won't be asked again about it until you reload.
        </p>
      </div>
    </AppDialog>

    <AppDialog v-model:open="discarding" title="Discard the draft?">
      <p class="text-sm text-ink-300">
        Every change since the last publish is thrown away. Panels are unaffected.
      </p>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="ed-btn" @click="discarding = false">Keep editing</button>
        <button type="button" class="ed-btn primary" @click="discard">Discard</button>
      </div>
    </AppDialog>

    <NameDialog
      :open="!!naming"
      :title="naming === 'template' ? 'Save as template' : 'Make shared'"
      :description="
        naming === 'template'
          ? 'Templates take parameters: write ${name} in its settings, then list the names under params.'
          : 'Other dashboards can then add it from the Add tab.'
      "
      :file="naming === 'template' ? 'templates/${name}.yaml' : 'shared/${name}.yaml'"
      :initial="naming === 'template' ? 'my-widget' : 'shared-piece'"
      :action="naming === 'template' ? 'Save' : 'Make shared'"
      :taken="
        (n) =>
          editor.files.value[naming === 'template' ? `templates/${n}.yaml` : `shared/${n}.yaml`] !==
          undefined
      "
      @update:open="(o) => !o && (naming = undefined)"
      @submit="named"
    />

    <PublishDialog v-if="publishing" v-model:open="publishing" @published="published" />

    <div
      v-if="editor.notice.value"
      class="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl border px-4 py-2 text-sm shadow-lg"
      :class="
        editor.notice.value.kind === 'error'
          ? 'border-live/50 bg-ink-850 text-live'
          : 'border-ink-600 bg-ink-850 text-ink-100'
      "
    >
      {{ editor.notice.value.text }}
    </div>
  </div>
</template>
