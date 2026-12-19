<script setup lang="ts">
/** A card with a title and its own grid of widgets. One column unless `columns` says otherwise. */
import { computed } from 'vue';
import type { PerBreakpoint, WidgetConfig } from '@enlighten/core/dashboard';
import GridLayout from '../GridLayout.vue';
import type { WidgetContext } from '../runtime.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const children = computed(() => (props.widget.widgets as WidgetConfig[] | undefined) ?? []);
const columns = computed(() => props.widget.columns as PerBreakpoint<number> | undefined);
const rows = computed(() => props.widget.rows as PerBreakpoint<number | 'auto'> | undefined);
const gap = computed(() => props.widget.gap as number | undefined);
</script>

<template>
  <section class="group" :class="{ card: widget.card !== false }">
    <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
    <GridLayout
      :widgets="children"
      :columns="columns"
      :rows="rows"
      :gap="gap"
      :default-columns="1"
    />
  </section>
</template>
