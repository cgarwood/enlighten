<script setup lang="ts">
/**
 * A page's or group's grid. Each widget sits where its `at` says for the current screen size.
 *
 * Phones never borrow a larger size's placement, which would squeeze a tablet layout onto a
 * narrow screen: without `phone:` values for `at` and `columns`, widgets flow in order down a
 * 4-column grid that scrolls. Tablets and desktops borrow each other's values.
 */
import { computed } from 'vue';
import {
  WIDGETS,
  pickBreakpoint,
  type Breakpoint,
  type PerBreakpoint,
  type WidgetConfig,
  type WidgetSpec,
} from '@enlighten/core/dashboard';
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
</script>

<template>
  <div class="grid" :class="{ fill: rows !== 'auto' }" :style="style">
    <template v-for="widget in widgets" :key="widget.id">
      <WidgetHost
        v-if="placement(widget) !== null"
        :widget="widget"
        :placement="placement(widget)!"
      />
    </template>
  </div>
</template>
