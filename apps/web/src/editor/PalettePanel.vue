<script setup lang="ts">
/**
 * What can be added: each widget type, each template, and shared pieces (files other dashboards
 * include). A click adds to the selected group, else the page or standby screen shown; dragging
 * a widget or template onto the canvas puts it where it is dropped.
 */
import { computed, onBeforeUnmount, ref } from 'vue';
import { dropTargetAt, type DropTarget, type Spot } from '../dashboard/editing.ts';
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

function newWidget(type: string): Record<string, unknown> {
  const widget: Record<string, unknown> = { type };
  if (type === 'label') widget.text = 'Label';
  else if (type === 'group') {
    widget.title = 'Group';
    widget.widgets = [];
  } else widget.title = humanize(type);
  return widget;
}
const newUse = (name: string) => ({ use: name, with: {} });

function add(widget: Record<string, unknown>) {
  if (suppressClick || !container.value) return;
  void editor.addWidget(container.value.loc, widget as never);
}

// ---------- Dragging onto the canvas ----------

interface PaletteDrag {
  widget: Record<string, unknown>;
  label: string;
  pointer: number;
  start: { x: number; y: number };
  moved: boolean;
  over?: DropTarget | undefined;
  spot?: Spot | undefined;
}
let drag: PaletteDrag | undefined;
let suppressClick = false;
const chip = ref<{ label: string; x: number; y: number }>();

function startDrag(event: PointerEvent, widget: Record<string, unknown>, label: string) {
  if (event.button !== 0) return;
  drag = {
    widget,
    label,
    pointer: event.pointerId,
    start: { x: event.clientX, y: event.clientY },
    moved: false,
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', stop);
}
function onMove(event: PointerEvent) {
  const d = drag;
  if (!d || event.pointerId !== d.pointer) return;
  if (!d.moved && Math.hypot(event.clientX - d.start.x, event.clientY - d.start.y) < 6) return;
  d.moved = true;
  chip.value = { label: d.label, x: event.clientX, y: event.clientY };
  const over = dropTargetAt(event.clientX, event.clientY);
  if (d.over && d.over !== over) d.over.clear();
  d.over = over?.container() ? over : undefined;
  d.spot = d.over?.preview(event.clientX, event.clientY, editor.sizeOf(d.widget as never));
}
function onUp(event: PointerEvent) {
  const d = drag;
  if (!d || event.pointerId !== d.pointer) return;
  const container = d.over?.container();
  stop();
  if (!d.moved) return;
  // The click that follows a drag released over the palette isn't an add.
  suppressClick = true;
  window.setTimeout(() => (suppressClick = false));
  if (container && d.spot)
    void editor.addWidget(editor.locOf(container), d.widget as never, d.spot);
}
function stop() {
  drag?.over?.clear();
  drag = undefined;
  chip.value = undefined;
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  window.removeEventListener('pointercancel', stop);
}
onBeforeUnmount(stop);

const editTemplate = (name: string) => {
  const file = Object.keys(editor.files.value).find(
    (f) => f.replace(/\.ya?ml$/, '') === `templates/${name}`,
  );
  if (file) editor.selected.value = locKey({ file, path: [] });
};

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
      <template v-if="container"
        >Click to add to {{ container.label }}, or drag onto the canvas.</template
      >
      <template v-else>Choose a page or standby to add widgets.</template>
    </p>
    <div
      v-if="chip"
      class="pointer-events-none fixed z-50 rounded-lg border border-accent bg-ink-850 px-2.5 py-1 text-xs shadow-lg"
      :style="{ left: `${chip.x + 12}px`, top: `${chip.y + 12}px` }"
    >
      {{ chip.label }}
    </div>
    <section>
      <h3 class="mb-1.5 px-1 text-xs font-bold uppercase tracking-wider text-ink-400">Widgets</h3>
      <ul class="space-y-1">
        <li v-for="t in types" :key="t.type">
          <button
            type="button"
            class="w-full rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-left hover:border-ink-600 disabled:opacity-50"
            :disabled="!container"
            :title="t.description"
            @pointerdown="startDrag($event, newWidget(t.type), humanize(t.type))"
            @click="add(newWidget(t.type))"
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
        <li v-for="t in templates" :key="t.name" class="relative">
          <button
            type="button"
            class="w-full rounded-lg border border-ink-700 bg-ink-900 px-2.5 py-1.5 pr-12 text-left hover:border-ink-600 disabled:opacity-50"
            :disabled="!container"
            @pointerdown="startDrag($event, newUse(t.name), humanize(t.name))"
            @click="add(newUse(t.name))"
          >
            <div class="font-medium">{{ humanize(t.name) }}</div>
            <div v-if="t.description" class="line-clamp-2 text-[11px] text-ink-400">
              {{ t.description }}
            </div>
          </button>
          <button
            type="button"
            class="absolute right-1.5 top-1.5 rounded px-1.5 py-0.5 text-[11px] text-ink-400 hover:bg-ink-800 hover:text-ink-100"
            title="Change the template itself"
            @click="editTemplate(t.name)"
          >
            Edit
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
