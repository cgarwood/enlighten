<script setup lang="ts">
/** A sequence as a list with its headings: playlist items, announcements, cues. */
import { computed, ref } from 'vue';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';
import { filterRows, useFollow, useSequence } from './sequence.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const slot = props.ctx.slot('sequence');
const { state, items, live, goTo, go, step } = useSequence(slot, props.ctx);

const term = ref('');

/** Item numbers skip headings. */
const rows = computed(() => {
  let n = 0;
  const all = items.value.map((item, index) => ({
    item,
    index,
    number: item.header ? undefined : ++n,
  }));
  return filterRows(all, term.value, (row) => row.item);
});

const list = ref<HTMLElement | null>(null);
useFollow(list, live, () => props.widget.follow !== false && !term.value);
</script>

<template>
  <section class="card cues-w">
    <header v-if="widget.title || widget.controls" class="seq-head">
      <div class="seq-title">
        <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
        <b v-if="state?.title">{{ state.title }}</b>
      </div>
      <div v-if="widget.controls" class="transport small">
        <button type="button" class="btn" aria-label="Previous" @click="step('previous')">
          <DashIcon name="prev" />
        </button>
        <button type="button" class="btn next" aria-label="Next" @click="step('next')">
          <DashIcon name="next" />
        </button>
      </div>
    </header>
    <label v-if="widget.search" class="search">
      <DashIcon name="search" />
      <input
        v-model="term"
        :placeholder="`Search ${state?.title ?? 'the list'}`"
        autocomplete="off"
      />
    </label>
    <div ref="list" class="list scroll">
      <p v-if="rows.length === 0" class="empty">
        {{ term ? `Nothing matches “${term}”.` : 'Nothing in the list.' }}
      </p>
      <template v-for="row in rows" :key="row.index">
        <div v-if="row.item.header" class="hdr">{{ row.item.label }}</div>
        <button
          v-else
          type="button"
          class="row"
          :class="{
            live: row.index === live,
            'is-pending': row.index === live && slot.isPending('sequence'),
            off: row.item.enabled === false,
          }"
          :data-index="row.index"
          :disabled="row.item.enabled === false || !goTo"
          :style="{ '--g': row.item.color }"
          :aria-current="row.index === live ? 'true' : undefined"
          @click="go(row.index)"
        >
          <span v-if="widget.numbers" class="num">{{ row.number }}</span>
          <DashIcon v-else name="layers" :class="{ tinted: row.item.color }" />
          <span class="n">{{ row.item.label }}</span>
          <span v-if="row.index === live" class="livedot" />
          <span v-else-if="row.item.text" class="k">{{ row.item.text }}</span>
        </button>
      </template>
    </div>
  </section>
</template>
