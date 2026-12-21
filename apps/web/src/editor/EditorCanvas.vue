<script setup lang="ts">
/**
 * The real dashboard renderer in a device frame (phone, tablet or desktop), scaled to fit,
 * with widgets that select, drag and resize instead of acting.
 */
import { computed, onBeforeUnmount, onMounted, provide, ref } from 'vue';
import DashboardPage from '../dashboard/DashboardPage.vue';
import { EDIT_BRIDGE, type EditBridge } from '../dashboard/editing.ts';
import { useEditor } from './context.ts';
import { FRAMES, locKey, parseKey } from './store.ts';

const editor = useEditor();

const bridge: EditBridge = {
  keyOf: (widget) => {
    const loc = editor.locate(widget);
    return loc ? locKey(loc) : undefined;
  },
  selected: () => editor.selected.value,
  select: (key) => (editor.selected.value = key),
  place: (key, cell, bp) => void editor.place(key, cell, bp),
  move: (key, container, spot) => void editor.moveTo(key, container, spot),
  sizeOf: (key) => editor.sizeOfItem(key),
  overlaps: (key) => editor.overlaps.value.get(key),
  readonly: (key) => !editor.editable(parseKey(key).file),
};
provide(EDIT_BRIDGE, bridge);

const frame = computed(() => FRAMES[editor.breakpoint.value]);
const area = ref<HTMLElement>();
const size = ref({ width: 1200, height: 800 });
let observer: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (entry) size.value = { width: entry.contentRect.width, height: entry.contentRect.height };
  });
  if (area.value) observer.observe(area.value);
});
onBeforeUnmount(() => observer?.disconnect());

const scale = computed(() =>
  Math.min(
    1,
    (size.value.width - 48) / frame.value.width,
    (size.value.height - 48) / frame.value.height,
  ),
);
const offset = computed(() => ({
  left: Math.max(24, (size.value.width - frame.value.width * scale.value) / 2),
  top: Math.max(24, (size.value.height - frame.value.height * scale.value) / 2),
}));

const preview = computed(() =>
  editor.dashboard.value
    ? {
        dashboard: editor.dashboard.value,
        page: editor.page.value,
        width: frame.value.width,
        screen: editor.screen.value,
      }
    : undefined,
);

/** A click on the canvas outside any widget clears the selection. */
function onBackground(event: PointerEvent) {
  if (!(event.target as Element).closest('.w')) editor.selected.value = undefined;
}
</script>

<template>
  <div
    ref="area"
    class="relative h-full w-full overflow-hidden bg-[#06070a]"
    @pointerdown="onBackground"
  >
    <div
      v-if="preview"
      class="editor-frame"
      :style="{
        width: `${frame.width}px`,
        height: `${frame.height}px`,
        transform: `translate(${offset.left}px, ${offset.top}px) scale(${scale})`,
      }"
    >
      <DashboardPage
        :preview="preview"
        @navigate="
          (p) => (
            (editor.page.value = p),
            (editor.screen.value = 'page'),
            (editor.selected.value = undefined)
          )
        "
      />
    </div>
    <div v-else class="grid h-full place-items-center p-8 text-center text-ink-400">
      <div>
        <p>This dashboard doesn't render yet.</p>
        <p class="mt-1 text-sm">See the problems below the canvas.</p>
      </div>
    </div>
    <div class="pointer-events-none absolute bottom-2 right-3 text-xs text-ink-400">
      {{ frame.label }} · {{ frame.width }}×{{ frame.height }} · {{ Math.round(scale * 100) }}%
    </div>
  </div>
</template>
