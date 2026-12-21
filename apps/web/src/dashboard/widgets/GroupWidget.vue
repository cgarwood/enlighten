<script setup lang="ts">
/**
 * A card with a title and its own grid of widgets. One column unless `columns` says otherwise.
 * With `tabs`, one widget at a time, chosen by a tab named after its title.
 */
import { computed, ref } from 'vue';
import type { PerBreakpoint, WidgetConfig } from '@enlighten/core/dashboard';
import GridLayout from '../GridLayout.vue';
import WidgetHost from '../WidgetHost.vue';
import type { WidgetContext } from '../runtime.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const children = computed(() => (props.widget.widgets as WidgetConfig[] | undefined) ?? []);
const columns = computed(() => props.widget.columns as PerBreakpoint<number> | undefined);
const rows = computed(() => props.widget.rows as PerBreakpoint<number | 'auto'> | undefined);
const gap = computed(() => props.widget.gap as number | undefined);

const tabs = computed(() => props.widget.tabs === true);
const tabIndex = ref(0);
const tabLabels = computed(() =>
  children.value.map((child) => String(props.ctx.evaluate(child.title) ?? child.type)),
);
/** The chosen widget, without its title: the tab already names it. */
const current = computed(() => {
  const child = children.value[Math.min(tabIndex.value, children.value.length - 1)];
  if (!child) return undefined;
  const { title: _title, ...rest } = child;
  return rest as WidgetConfig;
});
</script>

<template>
  <section class="group" :class="{ card: widget.card !== false, tabs }">
    <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
    <template v-if="tabs">
      <div class="seg" role="tablist">
        <button
          v-for="(label, index) in tabLabels"
          :key="index"
          type="button"
          role="tab"
          class="btn"
          :class="{ active: index === tabIndex }"
          :aria-selected="index === tabIndex"
          @click="tabIndex = index"
        >
          {{ label }}
        </button>
      </div>
      <div class="tab-body scroll">
        <WidgetHost
          v-if="current"
          :key="current.id ?? tabIndex"
          :widget="current"
          :placement="{}"
        />
      </div>
    </template>
    <GridLayout
      v-else
      :widgets="children"
      :columns="columns"
      :rows="rows"
      :gap="gap"
      :default-columns="1"
      :container="widget"
    />
  </section>
</template>
