<script setup lang="ts">
/**
 * What can be added: each widget type, each template, and shared pieces (files other dashboards
 * include). Added to the selected group, else the page or standby screen shown.
 */
import { computed } from 'vue';
import { WIDGETS, includePath, type WidgetSpec } from '@enlighten/core/dashboard';
import { useEditor } from './context.ts';
import { humanize } from './fields.ts';
import { locKey, type Loc } from './store.ts';

const editor = useEditor();

const types = computed(() =>
  Object.entries(WIDGETS as Record<string, WidgetSpec>).map(([type, spec]) => ({
    type,
    description: spec.description,
  })),
);

const templates = computed(() =>
  Object.entries(editor.files.value)
    .filter(([file]) => /^templates\/[^/]+\.ya?ml$/.test(file))
    .map(([file, value]) => ({
      name: file.slice('templates/'.length).replace(/\.ya?ml$/, ''),
      description: (value as { description?: string } | null)?.description,
    })),
);

/** Files holding a page or widget that aren't dashboards, themes or templates. */
const pieces = computed(() =>
  Object.entries(editor.workspace.value?.files ?? {})
    .filter(
      ([file, f]) => (f.kind === 'page' || f.kind === 'widget') && !file.startsWith('templates/'),
    )
    .map(([file, f]) => ({
      file,
      kind: f.kind,
      title: (f.value as { title?: string } | null)?.title ?? file,
    })),
);

/** The selected group, else the page or screen shown. */
const container = computed<{ loc: Loc; label: string } | undefined>(() => {
  const sel = editor.selection.value;
  if (
    sel &&
    typeof sel.value === 'object' &&
    sel.value &&
    (sel.value as { type?: string }).type === 'group'
  ) {
    return { loc: editor.locOf(sel.key), label: 'the selected group' };
  }
  if (editor.screen.value === 'standby') {
    return { loc: { file: editor.dashboardFile.value, path: ['standby'] }, label: 'standby' };
  }
  if (editor.screen.value === 'lock') return undefined;
  const loc = editor.pageLoc.value;
  return loc ? { loc, label: 'this page' } : undefined;
});

function addType(type: string) {
  if (!container.value) return;
  const widget: Record<string, unknown> = { type };
  if (type === 'label') widget.text = 'Label';
  else if (type === 'group') {
    widget.title = 'Group';
    widget.widgets = [];
  } else widget.title = humanize(type);
  void editor.addWidget(container.value.loc, widget as never);
}

function addTemplate(name: string) {
  if (!container.value) return;
  void editor.addWidget(container.value.loc, { use: name, with: {} } as never);
}

async function addPiece(file: string, kind: string) {
  if (kind === 'page') {
    const own = editor.dashboardFile.value;
    await editor.edit({ file: own, path: [] }, (root) => {
      const r = root as { pages?: unknown[] };
      r.pages = [...(r.pages ?? []), { $include: includePath(own, file) }];
    });
    return;
  }
  if (!container.value) return;
  // Widgets placed from a shared file keep its own `at`; nothing to add around an include.
  await editor.edit(container.value.loc, (target) => {
    const t = target as { widgets?: unknown[] };
    t.widgets = [...(t.widgets ?? []), { $include: includePath(container.value!.loc.file, file) }];
    return t;
  });
  editor.selected.value = locKey({ file, path: [] });
}
</script>

<template>
  <div class="space-y-5 p-3 text-sm">
    <p class="px-1 text-xs text-ink-400">
      <template v-if="container">Adds to {{ container.label }}.</template>
      <template v-else>Choose a page or standby to add widgets.</template>
    </p>
    <section>
      <h3 class="mb-1.5 px-1 text-xs font-bold uppercase tracking-wider text-ink-400">Widgets</h3>
      <ul class="space-y-1">
        <li v-for="t in types" :key="t.type">
          <button
            type="button"
            class="w-full rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-left hover:border-ink-600 disabled:opacity-50"
            :disabled="!container"
            :title="t.description"
            @click="addType(t.type)"
          >
            <div class="font-medium">{{ humanize(t.type) }}</div>
            <div class="line-clamp-2 text-[11px] text-ink-400">{{ t.description }}</div>
          </button>
        </li>
      </ul>
    </section>
    <section v-if="templates.length">
      <h3 class="mb-1.5 px-1 text-xs font-bold uppercase tracking-wider text-ink-400">Templates</h3>
      <ul class="space-y-1">
        <li v-for="t in templates" :key="t.name">
          <button
            type="button"
            class="w-full rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-left hover:border-ink-600 disabled:opacity-50"
            :disabled="!container"
            @click="addTemplate(t.name)"
          >
            <div class="font-medium">{{ humanize(t.name) }}</div>
            <div v-if="t.description" class="line-clamp-2 text-[11px] text-ink-400">
              {{ t.description }}
            </div>
          </button>
        </li>
      </ul>
    </section>
    <section v-if="pieces.length">
      <h3 class="mb-1.5 px-1 text-xs font-bold uppercase tracking-wider text-ink-400">
        Shared pieces
      </h3>
      <ul class="space-y-1">
        <li v-for="p in pieces" :key="p.file">
          <button
            type="button"
            class="w-full rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-left hover:border-ink-600"
            @click="addPiece(p.file, p.kind)"
          >
            <div class="font-medium">
              {{ p.title }} <span class="text-[11px] text-ink-400">{{ p.kind }}</span>
            </div>
            <div class="font-mono text-[11px] text-ink-400">{{ p.file }}</div>
          </button>
        </li>
      </ul>
    </section>
  </div>
</template>
