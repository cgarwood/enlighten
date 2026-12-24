<script setup lang="ts">
/**
 * One card in a list: a header that folds it, says what it is and does, and holds the buttons
 * to move, copy and delete it; its problems; and its fields.
 */
import { computed, ref, watch } from 'vue';
import { useForm } from './context.ts';
import type { Path } from './model.ts';

export interface CardControls {
  /** Just added: starts unfolded. */
  fresh?: boolean;
  first: boolean;
  last: boolean;
  remove: () => void;
  duplicate: () => void;
  move: (delta: number) => void;
  drag: (event: PointerEvent) => void;
}

const props = defineProps<{
  path: Path;
  kind: string;
  title?: string | undefined;
  summary?: string | undefined;
  controls?: CardControls | undefined;
  /** `enabled: false`: shown faded. */
  off?: boolean | undefined;
  /** Keys whose problems the fields show themselves. */
  fieldKeys?: string[] | undefined;
}>();

const form = useForm();
const problems = computed(() => form.problemsAt(props.path));
// Cards start folded, so a long script reads as a list; new ones and ones with errors open.
const open = ref(
  !props.controls || !!props.controls.fresh || problems.value.some((p) => p.severity === 'error'),
);
watch(form.fold, (fold) => (open.value = fold.open));
/** Problems no field below shows. */
const general = computed(() =>
  problems.value.filter((p) => {
    const key = p.path?.[props.path.length];
    return !open.value || typeof key !== 'string' || !props.fieldKeys?.includes(key);
  }),
);
const hasError = computed(() => problems.value.some((p) => p.severity === 'error'));
</script>

<template>
  <section
    class="af-card"
    :class="{ 'af-off': off, 'af-bad': hasError }"
    :data-path="path.join('.')"
  >
    <header class="af-head">
      <button
        v-if="controls"
        type="button"
        class="af-handle"
        title="Drag to move"
        aria-label="Drag to move"
        @pointerdown="controls.drag"
      >
        ⠿
      </button>
      <button
        type="button"
        class="af-fold"
        :aria-expanded="open"
        :title="open ? 'Fold' : 'Unfold'"
        @click="open = !open"
      >
        <span class="af-caret">{{ open ? '▾' : '▸' }}</span>
        <span class="af-kind">{{ kind }}</span>
        <span v-if="title" class="af-title">{{ title }}</span>
        <span v-if="summary && (!open || !title)" class="af-summary">{{ summary }}</span>
        <span v-if="off" class="af-tag">off</span>
        <span v-if="hasError && !open" class="af-tag bad">problem</span>
      </button>
      <div v-if="controls" class="af-tools">
        <button
          type="button"
          class="ed-btn small"
          title="Earlier"
          aria-label="Move earlier"
          :disabled="controls.first"
          @click="controls.move(-1)"
        >
          ↑
        </button>
        <button
          type="button"
          class="ed-btn small"
          title="Later"
          aria-label="Move later"
          :disabled="controls.last"
          @click="controls.move(1)"
        >
          ↓
        </button>
        <button
          type="button"
          class="ed-btn small"
          title="Duplicate"
          aria-label="Duplicate"
          @click="controls.duplicate"
        >
          ⧉
        </button>
        <button
          type="button"
          class="ed-btn small danger"
          title="Delete"
          aria-label="Delete"
          @click="controls.remove"
        >
          ✕
        </button>
      </div>
    </header>
    <ul v-if="general.length" class="af-problems">
      <li v-for="(p, i) in general" :key="i" :class="p.severity">{{ p.message }}</li>
    </ul>
    <div v-show="open" class="af-body">
      <slot :problems="problems" />
    </div>
  </section>
</template>
