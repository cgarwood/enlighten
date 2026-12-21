<script setup lang="ts">
/**
 * A page's or group's grid. Each widget sits where its `at` says for the current screen size.
 *
 * Phones never borrow a larger size's placement, which would squeeze a tablet layout onto a
 * narrow screen: without `phone:` values for `at` and `columns`, widgets flow in order down a
 * 4-column grid that scrolls. Tablets and desktops borrow each other's values.
 */
import { computed, onBeforeUnmount, ref } from 'vue';
import {
  WIDGETS,
  pickBreakpoint,
  type Breakpoint,
  type Cell,
  type PerBreakpoint,
  type WidgetConfig,
  type WidgetSpec,
} from '@enlighten/core/dashboard';
import { useEditBridge } from './editing.ts';
import { useRuntime } from './runtime.ts';
import WidgetHost from './WidgetHost.vue';

type PerBp<T> = PerBreakpoint<T>;

const props = defineProps<{
  widgets: WidgetConfig[];
  columns?: PerBp<number> | undefined;
  rows?: PerBp<number | 'auto'> | undefined;
  gap?: number | undefined;
  /** Default columns at tablet size and up. */
  defaultColumns: number;
}>();

const runtime = useRuntime();
const bp = runtime.breakpoint;

/**
 * A phone only uses values written for `phone`: a single value is a tablet layout, which a
 * phone shouldn't squeeze into its width.
 */
function own<T>(value: PerBp<T> | undefined): T | undefined {
  if (bp.value !== 'phone') return pickBreakpoint(value, bp.value);
  const isRecord = typeof value === 'object' && value !== null && !Array.isArray(value);
  return isRecord ? (value as Partial<Record<Breakpoint, T>>).phone : undefined;
}

const columns = computed(
  () => own(props.columns) ?? (bp.value === 'phone' ? 4 : props.defaultColumns),
);
const rows = computed(() => own(props.rows) ?? 'auto');

const style = computed(() => {
  const out: Record<string, string> = {
    gridTemplateColumns: `repeat(${columns.value}, minmax(0, 1fr))`,
  };
  if (rows.value === 'auto') out.gridAutoRows = 'minmax(var(--target), auto)';
  else out.gridTemplateRows = `repeat(${rows.value}, minmax(0, 1fr))`;
  if (props.gap !== undefined) out.gap = `${props.gap}px`;
  return out;
});

/** Where each widget goes, or null to hide it at this size. */
function placement(widget: WidgetConfig): Record<string, string> | null {
  const at = bp.value === 'phone' ? own(widget.at) : pickBreakpoint(widget.at, bp.value);
  if (at === false) return null;
  if (Array.isArray(at)) {
    const [x, y, w, h] = at;
    return { gridColumn: `${x} / span ${w}`, gridRow: `${y} / span ${h}` };
  }
  const spec = (WIDGETS as Record<string, WidgetSpec>)[widget.type];
  const [w, h] = widget.size ?? spec?.size ?? [columns.value, 1];
  return {
    gridColumn: `span ${Math.min(w, columns.value)}`,
    gridRow: `span ${rows.value === 'auto' && bp.value === 'phone' ? Math.min(h, 6) : h}`,
  };
}

// ---------- Editing: select, drag and resize on the grid ----------

const bridge = useEditBridge();
const gridEl = ref<HTMLElement>();
interface Drag {
  key: string;
  mode: 'move' | 'resize';
  pointer: number;
  start: { x: number; y: number };
  /** The widget's cell when the drag began. */
  from: Cell;
  /** The cell under the pointer when the drag began. */
  grab: [number, number];
  moved: boolean;
  tracks: { cols: number[]; rows: number[]; colGap: number; rowGap: number };
}
const drag = ref<Drag>();
const ghost = ref<Cell>();

const sizes = (value: string) =>
  value
    .split(' ')
    .map((v) => parseFloat(v))
    .filter((v) => !Number.isNaN(v));

/** The grid cell (1-based column and row) under a point on screen. */
function cellAt(clientX: number, clientY: number, tracks: Drag['tracks']): [number, number] {
  const el = gridEl.value!;
  const rect = el.getBoundingClientRect();
  const scale = rect.width / (el.offsetWidth || rect.width || 1);
  const pick = (offset: number, list: number[], gap: number, grow: boolean) => {
    let edge = 0;
    for (let i = 0; i < list.length; i++) {
      if (offset < edge + list[i]! + gap / 2) return i + 1;
      edge += list[i]! + gap;
    }
    if (!grow || list.length === 0) return Math.max(1, list.length);
    const step = list.at(-1)! + gap;
    return list.length + Math.max(1, Math.ceil((offset - edge + gap) / step));
  };
  return [
    pick((clientX - rect.left) / scale, tracks.cols, tracks.colGap, false),
    pick((clientY - rect.top) / scale, tracks.rows, tracks.rowGap, rows.value === 'auto'),
  ];
}

/** Where a rendered widget sits now, measured on screen (it may be auto-placed). */
function currentCell(host: HTMLElement, tracks: Drag['tracks']): Cell {
  const rect = host.getBoundingClientRect();
  const [x, y] = cellAt(rect.left + 2, rect.top + 2, tracks);
  const [x2, y2] = cellAt(rect.right - 2, rect.bottom - 2, tracks);
  return [x, y, Math.max(1, x2 - x + 1), Math.max(1, y2 - y + 1)];
}
const gapOf = (el: HTMLElement, axis: 'row' | 'column') =>
  parseFloat(getComputedStyle(el)[axis === 'row' ? 'rowGap' : 'columnGap']) || 0;

function onPointerDown(event: PointerEvent) {
  if (!bridge || event.button !== 0) return;
  const host = (event.target as Element).closest<HTMLElement>('.w');
  if (!host || host.parentElement !== gridEl.value) return;
  event.stopPropagation();
  const key = host.dataset.editKey;
  if (!key) return;
  event.preventDefault();
  bridge.select(key);
  if (bridge.readonly(key)) return;
  const el = gridEl.value!;
  const style = getComputedStyle(el);
  const tracks = {
    cols: sizes(style.gridTemplateColumns),
    rows: sizes(style.gridTemplateRows),
    colGap: gapOf(el, 'column'),
    rowGap: gapOf(el, 'row'),
  };
  const from = currentCell(host, tracks);
  const mode = (event.target as Element).closest('.edit-resize') ? 'resize' : 'move';
  drag.value = {
    key,
    mode,
    pointer: event.pointerId,
    start: { x: event.clientX, y: event.clientY },
    from,
    grab: cellAt(event.clientX, event.clientY, tracks),
    moved: false,
    tracks,
  };
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
}

function onPointerMove(event: PointerEvent) {
  const d = drag.value;
  if (!d || event.pointerId !== d.pointer) return;
  if (!d.moved && Math.hypot(event.clientX - d.start.x, event.clientY - d.start.y) < 6) return;
  d.moved = true;
  const [col, row] = cellAt(event.clientX, event.clientY, d.tracks);
  const [x, y, w, h] = d.from;
  const maxRows = rows.value === 'auto' ? Infinity : rows.value;
  if (d.mode === 'move') {
    const nx = Math.min(Math.max(1, x + col - d.grab[0]), Math.max(1, columns.value - w + 1));
    const ny = Math.min(Math.max(1, y + row - d.grab[1]), Math.max(1, maxRows - h + 1));
    ghost.value = [nx, ny, w, h];
  } else {
    const nw = Math.min(Math.max(1, col - x + 1), columns.value - x + 1);
    const nh = Math.min(Math.max(1, row - y + 1), maxRows - y + 1);
    ghost.value = [x, y, nw, nh];
  }
}

function onPointerUp(event: PointerEvent) {
  const d = drag.value;
  if (!d || event.pointerId !== d.pointer) return;
  const cell = ghost.value;
  stopDrag();
  if (d.moved && cell && cell.join() !== d.from.join()) bridge?.place(d.key, cell, bp.value);
}
function onPointerCancel() {
  stopDrag();
}
function stopDrag() {
  drag.value = undefined;
  ghost.value = undefined;
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerCancel);
}
onBeforeUnmount(stopDrag);

/** Lines for every cell while dragging, so it is clear where a widget can go. */
const guides = computed(() => {
  const d = drag.value;
  if (!d) return undefined;
  const extra = rows.value === 'auto' ? 4 : 0;
  const rowCount = d.tracks.rows.length + extra;
  const rowSize = d.tracks.rows.at(-1) ?? 60;
  return {
    count: columns.value * rowCount,
    style: {
      gridTemplateColumns: d.tracks.cols.map((c) => `${c}px`).join(' '),
      gridTemplateRows: [...d.tracks.rows, ...Array(extra).fill(rowSize)]
        .map((r) => `${r}px`)
        .join(' '),
      columnGap: `${d.tracks.colGap}px`,
      rowGap: `${d.tracks.rowGap}px`,
    },
  };
});
</script>

<template>
  <div
    ref="gridEl"
    class="grid"
    :class="{ fill: rows !== 'auto', 'edit-grid': bridge, 'edit-dragging': drag?.moved }"
    :style="style"
    @pointerdown="onPointerDown"
  >
    <template v-for="widget in widgets" :key="widget.id">
      <WidgetHost
        v-if="placement(widget) !== null"
        :widget="widget"
        :placement="placement(widget)!"
      />
    </template>
    <div v-if="guides && drag?.moved" class="edit-guides" :style="guides.style">
      <span v-for="i in guides.count" :key="i" />
    </div>
    <div
      v-if="ghost && drag?.moved"
      class="edit-ghost"
      :style="{
        gridColumn: `${ghost[0]} / span ${ghost[2]}`,
        gridRow: `${ghost[1]} / span ${ghost[3]}`,
      }"
    />
  </div>
</template>
