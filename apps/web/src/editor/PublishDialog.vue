<script setup lang="ts">
/**
 * Publishing a draft: what will be written (and which other dashboards that changes), what the
 * first save of a hand-written file converts or drops, and any errors that block it.
 */
import { computed, onMounted, ref } from 'vue';
import type { Issue } from '@enlighten/core/dashboard';
import AppDialog from '../components/ui/AppDialog.vue';
import { editorApi } from './api.ts';
import { useEditor } from './context.ts';

const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ published: [] }>();
const editor = useEditor();

const checking = ref(true);
const issues = ref<Issue[]>([]);
const error = ref<string>();
const conflicts = ref<string[]>();
const busy = ref(false);

onMounted(async () => {
  try {
    await editor.save();
    issues.value = (await editorApi.check(editor.dashboardId.value)).issues;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    checking.value = false;
  }
});

const files = computed(() =>
  Object.entries(editor.draft.value).map(([file, f]) => {
    const ws = editor.workspace.value?.files[file];
    return {
      file,
      status: f.value === null ? 'removed' : ws ? 'changed' : 'new',
      usedBy: f.value === null ? [] : editor.usedBy(file),
      migration: ws && f.value !== null ? ws.migration : undefined,
      stale: editor.staleFiles.value.includes(file),
    };
  }),
);

async function publish(force = false) {
  busy.value = true;
  error.value = undefined;
  try {
    const result = await editorApi.publish(editor.dashboardId.value, force);
    if (result.ok) {
      open.value = false;
      emit('published');
    } else if (result.reason === 'conflict') {
      conflicts.value = result.files;
    } else if (result.reason === 'invalid') {
      issues.value = result.issues;
    } else if (result.reason === 'readonly') {
      error.value = `These files say "editor: false" and can't be written: ${result.files.join(', ')}`;
    } else {
      error.value = 'Nothing to publish.';
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AppDialog v-model:open="open" title="Publish changes" wide>
    <div class="space-y-4 text-sm">
      <ul class="space-y-2">
        <li v-for="f in files" :key="f.file" class="rounded-lg border border-ink-700 px-3 py-2">
          <div class="flex items-center justify-between gap-2">
            <span class="font-mono text-xs">{{ f.file }}</span>
            <span class="text-xs" :class="f.status === 'removed' ? 'text-live' : 'text-ink-400'">{{
              f.status
            }}</span>
          </div>
          <p v-if="f.usedBy.length" class="mt-1 text-xs text-pending">
            Also changes {{ f.usedBy.join(', ') }}.
          </p>
          <p v-if="f.stale" class="mt-1 text-xs text-pending">
            Changed on disk since this draft started; publishing replaces that change.
          </p>
          <template
            v-if="
              f.migration &&
              (f.migration.notes || f.migration.dropped.length || f.migration.expanded)
            "
          >
            <p class="mt-1 text-xs text-ink-300">
              First save by the editor:
              <template v-if="f.migration.notes"
                >{{ f.migration.notes }} comment{{ f.migration.notes === 1 ? '' : 's' }} become
                notes.</template
              >
              <template v-if="f.migration.expanded">
                Anchors and merge keys are written out in full.</template
              >
            </p>
            <div v-if="f.migration.dropped.length" class="mt-1 text-xs text-live">
              These comments have nowhere to go and are dropped:
              <ul class="ml-4 list-disc">
                <li v-for="(c, i) in f.migration.dropped" :key="i" class="font-mono">{{ c }}</li>
              </ul>
            </div>
          </template>
        </li>
      </ul>

      <p v-if="checking" class="text-ink-400">Checking…</p>
      <div v-else-if="issues.length" class="rounded-lg border border-live/50 bg-live/10 p-3">
        <p class="mb-1 font-semibold">Publishing would add these errors, so it is blocked:</p>
        <ul class="ml-4 list-disc space-y-0.5 text-xs">
          <li v-for="(i, n) in issues" :key="n">
            <span class="font-mono">{{ [i.file, i.path].filter(Boolean).join(' · ') }}</span>
            {{ i.message }}
          </li>
        </ul>
      </div>

      <div v-if="conflicts" class="rounded-lg border border-pending/50 bg-pending/10 p-3">
        <p class="font-semibold">Someone changed these files since your draft started:</p>
        <ul class="ml-4 list-disc font-mono text-xs">
          <li v-for="c in conflicts" :key="c">{{ c }}</li>
        </ul>
        <p class="mt-1 text-xs">
          Publishing anyway replaces their change (it is kept in the history).
        </p>
      </div>

      <p v-if="error" class="text-live">{{ error }}</p>
      <p class="text-xs text-ink-400">
        The files being replaced are kept, so this can be rolled back from Dashboards › History.
      </p>

      <div class="flex justify-end gap-2">
        <button type="button" class="ed-btn" @click="open = false">Cancel</button>
        <button
          v-if="conflicts"
          type="button"
          class="ed-btn primary"
          :disabled="busy"
          @click="publish(true)"
        >
          Publish anyway
        </button>
        <button
          v-else
          type="button"
          class="ed-btn primary"
          :disabled="busy || checking || issues.length > 0 || files.length === 0"
          @click="publish(false)"
        >
          Publish
        </button>
      </div>
    </div>
  </AppDialog>
</template>
