<script setup lang="ts">
/** A labelled field of a card, with the problems found at its key. */
import { computed } from 'vue';
import type { Path, Problem } from './model.ts';

const props = defineProps<{
  label: string;
  hint?: string | undefined;
  /** The card's path and problems, and the key this field edits. */
  at?: Path | undefined;
  problems?: Problem[] | undefined;
  name?: string | undefined;
  /** Holds a template field, which reports its own syntax errors as they are typed. */
  template?: boolean | undefined;
}>();
/** What a template field says itself: syntax errors, and names that aren't aliases. */
const TEMPLATE_ERROR = /^Empty \{\{ \}\}$| in \{\{ .* \}\}$|^No entity alias /s;
const mine = computed(() =>
  props.name && props.at && props.problems
    ? props.problems.filter(
        (p) =>
          p.path?.[props.at!.length] === props.name &&
          !(props.template && TEMPLATE_ERROR.test(p.message)),
      )
    : [],
);
</script>

<template>
  <div class="af-field" :class="{ 'af-field-bad': mine.some((p) => p.severity === 'error') }">
    <span class="ed-label">{{ label }}</span>
    <slot />
    <p v-for="(p, i) in mine" :key="i" :class="p.severity === 'error' ? 'ed-error' : 'af-warn'">
      {{ p.message }}
    </p>
    <p v-if="hint" class="ed-hint">{{ hint }}</p>
  </div>
</template>
