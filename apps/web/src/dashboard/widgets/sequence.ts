/** Shared by the slide grid and cue list: a sequence's items, the live one, and going to one. */
import { computed, nextTick, watch, type Ref } from 'vue';
import type { SequenceItem, SequenceState } from '@enlighten/core';
import type { SlotHandle, WidgetContext } from '../runtime.ts';

export function useSequence(slot: SlotHandle, ctx: WidgetContext) {
  const state = computed(() => slot.state<SequenceState>('sequence'));
  const items = computed<SequenceItem[]>(() => state.value?.items ?? []);
  const deviceId = computed(() => slot.snapshot.value?.definition.deviceId);

  /** The live index, or the one asked for while the device confirms it. */
  const live = computed(() => {
    const pending = slot.pending('sequence');
    return typeof pending === 'number' ? pending : (state.value?.index ?? null);
  });
  const goTo = computed(() => {
    const meta = slot.snapshot.value?.definition.capabilities.sequence as
      { goTo?: boolean } | undefined;
    return meta?.goTo !== false;
  });

  async function go(index: number) {
    const item = items.value[index];
    if (!item || item.header || item.enabled === false || !goTo.value) return;
    if (!(await ctx.confirmed())) return;
    slot.send(
      'sequence',
      'go',
      { index, id: item.id },
      { target: index, confirmedBy: (s) => (s as SequenceState).index === index },
    );
  }

  function step(direction: 'next' | 'previous') {
    slot.send('sequence', direction);
  }

  return { state, items, deviceId, live, goTo, go, step };
}

/** Scroll the live element into view when it changes, if `follow` isn't turned off. */
export function useFollow(
  container: Ref<HTMLElement | null>,
  live: Ref<number | null>,
  enabled: () => boolean,
) {
  watch(
    live,
    async (index) => {
      if (index === null || !enabled()) return;
      await nextTick();
      container.value
        ?.querySelector(`[data-index="${index}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
    { immediate: true },
  );
}

/** The item after the live one, passing over headings and items that can't be gone to. */
export function nextItem(items: SequenceItem[], live: number | null): SequenceItem | undefined {
  if (live === null) return undefined;
  return items.slice(live + 1).find((item) => !item.header && item.enabled !== false);
}

/** Where the live item is, counting from 1 and leaving out headings. */
export function positionOf(items: SequenceItem[], live: number): number {
  return live + 1 - items.slice(0, live).filter((item) => item.header).length;
}

interface Listed {
  label: string;
  header?: boolean | undefined;
}

/** Rows whose label contains `term`, each kept under its heading; headings with none go. */
export function filterRows<T>(rows: T[], term: string, item: (row: T) => Listed): T[] {
  const needle = term.trim().toLowerCase();
  if (!needle) return rows;
  const out: T[] = [];
  let heading: T | undefined;
  for (const row of rows) {
    const listed = item(row);
    if (listed.header) {
      heading = row;
      continue;
    }
    if (!listed.label.toLowerCase().includes(needle)) continue;
    if (heading !== undefined) {
      out.push(heading);
      heading = undefined;
    }
    out.push(row);
  }
  return out;
}
