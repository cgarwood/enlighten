<script setup lang="ts">
/**
 * A list of cards (steps, triggers, conditions or choices): add, delete, duplicate, and reorder
 * with the buttons or by dragging a card's handle, which works with a finger as with a mouse.
 */
import { onBeforeUnmount, ref } from 'vue';
import { duplicate, moved, type Path } from './model.ts';

const props = defineProps<{
  items: unknown[];
  path: Path;
  /** What the add menu offers: value and label. */
  options: readonly (readonly [string, string])[];
  addLabel: string;
  create: (kind: string) => unknown;
}>();
const emit = defineEmits<{ update: [items: unknown[]] }>();

const box = ref<HTMLElement>();
const set = (index: number, value: unknown) => {
  const next = [...props.items];
  next[index] = value;
  emit('update', next);
};
const remove = (index: number) =>
  emit(
    'update',
    props.items.filter((_, i) => i !== index),
  );
const copy = (index: number) => {
  const next = [...props.items];
  next.splice(index + 1, 0, duplicate(props.items[index]));
  emit('update', next);
};
const move = (index: number, delta: number) =>
  emit('update', moved(props.items, index, index + delta));

/** The card just added, which opens unfolded. */
const added = ref<number>();
function add(event: Event) {
  const select = event.target as HTMLSelectElement;
  if (!select.value) return;
  added.value = props.items.length;
  emit('update', [...props.items, props.create(select.value)]);
  select.value = '';
}

// ---------- Dragging ----------

const dragging = ref<number>();
/** Where the card would go: before the card with this index (the length: at the end). */
const dropAt = ref<number>();

function cards(): HTMLElement[] {
  return box.value
    ? ([...box.value.children].filter(
        (el) => el instanceof HTMLElement && 'card' in el.dataset,
      ) as HTMLElement[])
    : [];
}
function onMove(event: PointerEvent) {
  const list = cards();
  const at = list.findIndex((el) => {
    const r = el.getBoundingClientRect();
    return event.clientY < r.top + r.height / 2;
  });
  dropAt.value = at < 0 ? list.length : at;
}
function stop() {
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  window.removeEventListener('pointercancel', stop);
  dragging.value = dropAt.value = undefined;
}
function onUp() {
  const from = dragging.value;
  const to = dropAt.value;
  stop();
  if (from === undefined || to === undefined || to === from || to === from + 1) return;
  emit('update', moved(props.items, from, to > from ? to - 1 : to));
}
function startDrag(event: PointerEvent, index: number) {
  if (event.button !== 0) return;
  event.preventDefault();
  dragging.value = index;
  dropAt.value = index;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', stop);
}
onBeforeUnmount(stop);
</script>

<template>
  <div class="space-y-2">
    <div ref="box" class="space-y-2" :class="{ 'af-dragging': dragging !== undefined }">
      <template v-for="(item, i) in items" :key="i">
        <div v-if="dropAt === i && dragging !== undefined" class="af-drop" />
        <div data-card :class="{ 'opacity-50': dragging === i }">
          <slot
            :item="item"
            :index="i"
            :path="[...path, i]"
            :set="(value: unknown) => set(i, value)"
            :controls="{
              fresh: added === i,
              first: i === 0,
              last: i === items.length - 1,
              remove: () => remove(i),
              duplicate: () => copy(i),
              move: (delta: number) => move(i, delta),
              drag: (event: PointerEvent) => startDrag(event, i),
            }"
          />
        </div>
      </template>
      <div v-if="dropAt === items.length && dragging !== undefined" class="af-drop" />
    </div>
    <select class="ed-input af-add" :aria-label="addLabel" @change="add">
      <option value="">+ {{ addLabel }}…</option>
      <option v-for="[value, label] in options" :key="value" :value="value">{{ label }}</option>
    </select>
  </div>
</template>
