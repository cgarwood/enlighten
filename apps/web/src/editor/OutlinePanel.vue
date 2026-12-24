<script setup lang="ts">
/**
 * Pages and the screens (standby, lock) to edit, and the widgets on the one shown, as a tree.
 * Clicking selects; widgets that come from a shared file or a template say so.
 */
import { computed } from 'vue';
import { includeTarget, isInclude, resolveRef, type WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../dashboard/DashIcon.vue';
import { useEditor } from './context.ts';
import { humanize } from './fields.ts';
import { locKey, type Loc } from './store.ts';

const editor = useEditor();

interface Row {
  key: string;
  depth: number;
  label: string;
  type: string;
  shared: boolean;
  template: string | undefined;
  hidden: boolean;
  /** Not on the canvas: it has errors (see Problems). */
  broken: boolean;
}

type RawMap = Record<string, unknown>;
const isMap = (v: unknown): v is RawMap => typeof v === 'object' && v !== null && !Array.isArray(v);
function valueAt(loc: Loc): unknown {
  let node: unknown = editor.files.value[loc.file];
  for (const k of loc.path)
    node = isMap(node) || Array.isArray(node) ? (node as RawMap)[k as string] : undefined;
  return node;
}

/** The name an entity reference shows on panels (its friendly name, else the driver's). */
function entityName(ref: unknown): string {
  const refs = editor.dashboard.value?.refs;
  if (typeof ref !== 'string' || !refs || ref.includes('{{')) return '';
  const resolved = resolveRef(ref, refs);
  if (!resolved.ok) return '';
  return editor.entities.value.find((e) => e.id === resolved.id)?.name ?? '';
}

/** The widgets as written (so broken ones are listed too), includes followed. */
const rows = computed<Row[]>(() => {
  const container: Loc | undefined =
    editor.screen.value === 'standby'
      ? { file: editor.dashboardFile.value, path: ['standby'] }
      : editor.screen.value === 'page'
        ? editor.pageLoc.value
        : undefined;
  if (!container) return [];
  const rendered = new Set<string>();
  const mark = (widgets: unknown) => {
    for (const w of (widgets as WidgetConfig[] | undefined) ?? []) {
      const loc = editor.locate(w);
      if (loc) rendered.add(locKey(loc));
      mark(w.widgets);
    }
  };
  mark(
    editor.screen.value === 'standby'
      ? editor.dashboard.value?.standby?.widgets
      : editor.currentPage.value?.widgets,
  );

  const out: Row[] = [];
  const visit = (loc: Loc, depth: number) => {
    const list = (valueAt(loc) as RawMap | undefined)?.widgets;
    if (!Array.isArray(list)) return;
    list.forEach((item, i) => {
      let at: Loc = { file: loc.file, path: [...loc.path, 'widgets', i], via: loc.via };
      let value: unknown = item;
      if (isInclude(item)) {
        const target = includeTarget(loc.file, item.$include);
        if (!target) return;
        at = { file: target, path: [], via: at };
        value = editor.files.value[target];
      }
      if (!isMap(value)) return;
      const key = locKey(at);
      const type = typeof value.type === 'string' ? value.type : 'template';
      const title =
        typeof value.title === 'string'
          ? value.title
          : typeof value.text === 'string'
            ? value.text
            : '';
      const name =
        typeof value.with === 'object' &&
        value.with &&
        typeof (value.with as RawMap).title === 'string'
          ? ((value.with as RawMap).title as string)
          : '';
      out.push({
        key,
        depth,
        label:
          title ||
          name ||
          entityName(value.entity) ||
          humanize(typeof value.use === 'string' ? value.use : type),
        type,
        shared: at.file !== editor.dashboardFile.value,
        template: typeof value.use === 'string' ? value.use : undefined,
        hidden: value.at === false,
        broken: !rendered.has(key),
      });
      if (Array.isArray(value.widgets)) visit(at, depth + 1);
    });
  };
  visit(container, 0);
  return out;
});

const pages = computed(() =>
  (editor.dashboard.value?.pages ?? []).map((p) => {
    const loc = editor.locate(p);
    return {
      id: p.id,
      title: p.title,
      icon: p.icon,
      nav: p.nav,
      key: loc ? locKey(loc) : undefined,
      shared: !!loc && loc.file !== editor.dashboardFile.value,
    };
  }),
);

function showPage(id: string, key: string | undefined) {
  editor.screen.value = 'page';
  editor.page.value = id;
  editor.selected.value = key;
}
function showScreen(screen: 'standby' | 'lock') {
  editor.screen.value = screen;
  editor.selected.value = undefined;
}
</script>

<template>
  <div class="space-y-5 p-3 text-sm">
    <section>
      <div class="mb-1.5 flex items-center justify-between px-1">
        <h3 class="text-xs font-bold uppercase tracking-wider text-ink-400">Pages</h3>
        <button type="button" class="ed-btn small" @click="editor.addPage()">+ Page</button>
      </div>
      <ul>
        <li v-for="p in pages" :key="p.id">
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-ink-800"
            :class="{
              'bg-ink-800 text-white': editor.screen.value === 'page' && editor.page.value === p.id,
            }"
            @click="showPage(p.id, p.key)"
          >
            <DashIcon :name="p.icon" class="h-4 w-4 shrink-0 opacity-70" />
            <span class="flex-1 truncate">{{ p.title }}</span>
            <span v-if="!p.nav" class="text-[10px] text-ink-400">hidden</span>
            <span v-if="p.shared" class="rounded bg-pending/20 px-1 text-[10px] text-pending"
              >shared</span
            >
          </button>
        </li>
      </ul>
      <div class="mt-1 flex gap-1 px-1">
        <button
          type="button"
          class="ed-btn small flex-1 justify-center"
          :class="{ '!border-accent': editor.screen.value === 'standby' }"
          @click="showScreen('standby')"
        >
          Standby
        </button>
        <button
          type="button"
          class="ed-btn small flex-1 justify-center"
          :class="{ '!border-accent': editor.screen.value === 'lock' }"
          @click="showScreen('lock')"
        >
          Lock
        </button>
      </div>
    </section>

    <section>
      <h3 class="mb-1.5 px-1 text-xs font-bold uppercase tracking-wider text-ink-400">
        {{
          editor.screen.value === 'page'
            ? 'On this page'
            : editor.screen.value === 'standby'
              ? 'On standby'
              : 'Lock screen'
        }}
      </h3>
      <p v-if="editor.screen.value === 'lock'" class="px-1 text-xs text-ink-400">
        The lock screen has no widgets; its settings are on the right.
      </p>
      <p v-else-if="rows.length === 0" class="px-1 text-xs text-ink-400">
        Nothing yet. Add widgets from below.
      </p>
      <ul>
        <li v-for="row in rows" :key="row.key">
          <button
            type="button"
            class="flex w-full items-center gap-1.5 rounded-lg py-1 pr-2 text-left hover:bg-ink-800"
            :class="{ 'bg-accent/15 text-white': row.key === editor.selected.value }"
            :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
            :title="
              row.broken ? 'Not shown: it has errors (see the errors button above)' : undefined
            "
            @click="editor.selected.value = row.key"
          >
            <span v-if="row.broken" class="text-live">!</span>
            <span class="flex-1 truncate" :class="{ 'opacity-50': row.hidden }">{{
              row.label
            }}</span>
            <span v-if="row.template" class="rounded bg-ink-700 px-1 text-[10px] text-ink-300">{{
              row.template
            }}</span>
            <span v-else class="text-[10px] text-ink-400">{{ row.type }}</span>
            <span v-if="row.shared" class="rounded bg-pending/20 px-1 text-[10px] text-pending"
              >shared</span
            >
          </button>
        </li>
      </ul>
    </section>
  </div>
</template>
