<script setup lang="ts">
/**
 * A page's or group's grid. Each widget sits where its `at` says for the current screen size.
 *
 * Phones never borrow a larger size's placement, which would squeeze a tablet layout onto a
 * narrow screen: without `phone:` values for `at` and `columns`, widgets flow in order down a
 * 4-column grid that scrolls. Tablets and desktops borrow each other's values.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  WIDGETS,
  pickBreakpoint,
  type Breakpoint,
  type Cell,
  type PerBreakpoint,
  type WidgetConfig,
  type WidgetSpec,
} from '@enlighten/core/dashboard';
import {
  addDropTarget,
  dropTargetAt,
  removeDropTarget,
  useEditBridge,
  type DropTarget,
  type Spot,
} from './editing.ts';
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
  /** The page or group these widgets belong to, so the editor can drop widgets into it. */
  container?: object | undefined;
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

// ---------- Editing: select, drag and resize on the grid, and drops from elsewhere ----------

const bridge = useEditBridge();
const gridEl = ref<HTMLElement>();
const containerKey = computed(() => (props.container ? bridge?.keyOf(props.container) : undefined));

interface Tracks {
  cols: number[];
  rows: number[];
  colGap: number;
  rowGap: number;
}
interface Drag {
  key: string;
  host: HTMLElement;
  mode: 'move' | 'resize';
  pointer: number;
  start: { x: number; y: number };
  /** The widget's cell when the drag began. */
  from: Cell;
  /** The cell under the pointer when the drag began. */
  grab: [number, number];
  moved: boolean;
  tracks: Tracks;
  /** Another grid the widget is over, and where it would land there. */
  elsewhere?: { target: DropTarget; spot: Spot } | undefined;
}
const drag = ref<Drag>();
const ghost = ref<Cell>();
/** Something dragged here from another grid or the palette. */
const drop = ref<{ cell: Cell; tracks: Tracks }>();

const sizes = (value: string) =>
  value
    .split(' ')
    .map((v) => parseFloat(v))
    .filter((v) => !Number.isNaN(v));
const gapOf = (el: HTMLElement, axis: 'row' | 'column') =>
  parseFloat(getComputedStyle(el)[axis === 'row' ? 'rowGap' : 'columnGap']) || 0;

function measure(): Tracks {
  const el = gridEl.value!;
  const style = getComputedStyle(el);
  return {
    cols: sizes(style.gridTemplateColumns),
    rows: sizes(style.gridTemplateRows),
    colGap: gapOf(el, 'column'),
    rowGap: gapOf(el, 'row'),
  };
}

/** The grid cell (1-based column and row) under a point on screen. */
function cellAt(clientX: number, clientY: number, tracks: Tracks): [number, number] {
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
function currentCell(host: HTMLElement, tracks: Tracks): Cell {
  const rect = host.getBoundingClientRect();
  const [x, y] = cellAt(rect.left + 2, rect.top + 2, tracks);
  const [x2, y2] = cellAt(rect.right - 2, rect.bottom - 2, tracks);
  return [x, y, Math.max(1, x2 - x + 1), Math.max(1, y2 - y + 1)];
}

const maxRows = () => (rows.value === 'auto' ? Infinity : rows.value);

/** A cell of `w`×`h` with its top-left at (col, row), kept inside the grid. */
function clampCell(col: number, row: number, w: number, h: number): Cell {
  const width = Math.min(w, columns.value);
  const height = Math.min(h, maxRows());
  return [
    Math.min(Math.max(1, col), Math.max(1, columns.value - width + 1)),
    Math.min(Math.max(1, row), Math.max(1, maxRows() - height + 1)),
    width,
    height,
  ];
}

const target: DropTarget = {
  get el() {
    return gridEl.value!;
  },
  container: () => containerKey.value,
  preview(x, y, [w, h]) {
    if (!gridEl.value) return undefined;
    const tracks = measure();
    const [col, row] = cellAt(x, y, tracks);
    const cell = clampCell(col, row, w, h);
    drop.value = { cell, tracks };
    // For grids that flow in order: before the first widget whose middle is below the pointer.
    const hosts = [...gridEl.value.children].filter((c) => c.classList.contains('w'));
    const index = hosts.filter((c) => {
      const r = c.getBoundingClientRect();
      return r.top + r.height / 2 < y;
    }).length;
    return { cell, index };
  },
  clear() {
    drop.value = undefined;
  },
};
onMounted(() => {
  if (bridge) addDropTarget(target);
});
onBeforeUnmount(() => removeDropTarget(target));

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
  const tracks = measure();
  const from = currentCell(host, tracks);
  const mode = (event.target as Element).closest('.edit-resize') ? 'resize' : 'move';
  drag.value = {
    key,
    host,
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
  const [x, y, w, h] = d.from;

  // Over another grid (into a group, or out of one): show it landing there instead.
  if (d.mode === 'move') {
    const over = dropTargetAt(event.clientX, event.clientY, d.host);
    if (over && over !== target && over.container()) {
      if (d.elsewhere && d.elsewhere.target !== over) d.elsewhere.target.clear();
      const size = bridge?.sizeOf(d.key) ?? [w, h];
      const spot = over.preview(event.clientX, event.clientY, size);
      d.elsewhere = spot ? { target: over, spot } : undefined;
      ghost.value = undefined;
      return;
    }
    d.elsewhere?.target.clear();
    d.elsewhere = undefined;
  }

  const [col, row] = cellAt(event.clientX, event.clientY, d.tracks);
  if (d.mode === 'move') {
    ghost.value = clampCell(x + col - d.grab[0], y + row - d.grab[1], w, h);
  } else {
    const nw = Math.min(Math.max(1, col - x + 1), columns.value - x + 1);
    const nh = Math.min(Math.max(1, row - y + 1), maxRows() - y + 1);
    ghost.value = [x, y, nw, nh];
  }
}

function onPointerUp(event: PointerEvent) {
  const d = drag.value;
  if (!d || event.pointerId !== d.pointer) return;
  const cell = ghost.value;
  const elsewhere = d.elsewhere;
  stopDrag();
  if (elsewhere) {
    const container = elsewhere.target.container();
    if (container) bridge?.move(d.key, container, elsewhere.spot, bp.value);
  } else if (d.moved && cell && cell.join() !== d.from.join()) {
    bridge?.place(d.key, cell, bp.value);
  }
}
function onPointerCancel() {
  stopDrag();
}
function stopDrag() {
  drag.value?.elsewhere?.target.clear();
  drag.value = undefined;
  ghost.value = undefined;
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerCancel);
}
onBeforeUnmount(stopDrag);

const shownGhost = computed(
  () => (drag.value?.moved ? ghost.value : undefined) ?? drop.value?.cell,
);

/** Lines for every cell while dragging, so it is clear where a widget can go. */
const guides = computed(() => {
  const tracks = drag.value?.moved && ghost.value ? drag.value.tracks : drop.value?.tracks;
  if (!tracks) return undefined;
  const extra = rows.value === 'auto' ? 4 : 0;
  const rowCount = tracks.rows.length + extra;
  const rowSize = tracks.rows.at(-1) ?? 60;
  return {
    count: columns.value * rowCount,
    style: {
      gridTemplateColumns: tracks.cols.map((c) => `${c}px`).join(' '),
      gridTemplateRows: [...tracks.rows, ...Array(extra).fill(rowSize)]
        .map((r) => `${r}px`)
        .join(' '),
      columnGap: `${tracks.colGap}px`,
      rowGap: `${tracks.rowGap}px`,
    },
  };
});
</script>

<template>
  <div
    ref="gridEl"
    class="grid"
    :class="{
      fill: rows !== 'auto',
      'edit-grid': bridge,
      'edit-dragging': drag?.moved,
      'edit-drop': drop,
    }"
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
    <div v-if="guides" class="edit-guides" :style="guides.style">
      <span v-for="i in guides.count" :key="i" />
    </div>
    <div
      v-if="shownGhost"
      class="edit-ghost"
      :style="{
        gridColumn: `${shownGhost[0]} / span ${shownGhost[2]}`,
        gridRow: `${shownGhost[1]} / span ${shownGhost[3]}`,
      }"
    />
  </div>
</template>
