<script setup lang="ts">
/** The slides on screen as a grid of pictures, each with its group's colour, the live one lit. */
import { computed, ref } from 'vue';
import { assetUrl } from '@enlighten/core';
import { pickBreakpoint, type PerBreakpoint, type WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';
import { useFollow, useSequence } from './sequence.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const slot = props.ctx.slot('sequence');
const { state, items, deviceId, live, goTo, go, step } = useSequence(slot, props.ctx);

const show = computed(
  () => (props.widget.show as 'image' | 'text' | 'both' | undefined) ?? 'image',
);
const columns = computed(() => {
  const own = pickBreakpoint(
    props.widget.columns as PerBreakpoint<number> | undefined,
    props.ctx.runtime.breakpoint.value,
  );
  return own ?? (props.ctx.runtime.breakpoint.value === 'phone' ? 2 : 3);
});

interface Tile {
  index: number;
  label: string;
  group: string | undefined;
  text: string | undefined;
  image: string | undefined;
  color: string | undefined;
  enabled: boolean;
}
interface Section {
  key: string;
  name: string | undefined;
  tiles: Tile[];
}

/** With `sections`, consecutive slides of one group make a section under its heading. */
const sections = computed<Section[]>(() => {
  const out: Section[] = [];
  const split = props.widget.sections === true;
  items.value.forEach((item, index) => {
    if (item.header) return;
    const tile: Tile = {
      index,
      label: item.label,
      group: item.group,
      text: item.text,
      image:
        item.image && deviceId.value && show.value !== 'text'
          ? assetUrl(deviceId.value, item.image)
          : undefined,
      color: item.color,
      enabled: item.enabled !== false,
    };
    const last = out.at(-1);
    if (last && (!split || last.name === item.group)) last.tiles.push(tile);
    else out.push({ key: `${index}`, name: split ? item.group : undefined, tiles: [tile] });
  });
  return out;
});

const count = computed(() => items.value.filter((item) => !item.header).length);
const subtitle = computed(() => {
  if (!state.value?.title) return '';
  if (live.value === null) return `${count.value} slides · cleared`;
  return `Slide ${live.value + 1} of ${count.value || (state.value.count ?? '?')}`;
});

const grid = ref<HTMLElement | null>(null);
useFollow(grid, live, () => props.widget.follow !== false);
</script>

<template>
  <section class="card slides-w">
    <header class="phead">
      <div class="seq-title">
        <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
        <h2>{{ state?.title ?? 'Nothing on screen' }}</h2>
        <div v-if="subtitle" class="sub">{{ subtitle }}</div>
      </div>
      <span v-if="live !== null" class="pill on">Live</span>
    </header>
    <div ref="grid" class="slides-scroll scroll">
      <p v-if="sections.length === 0" class="empty">
        {{ state?.title ? 'No slides to show.' : 'No presentation is on screen.' }}
      </p>
      <template v-for="section in sections" :key="section.key">
        <div v-if="section.name" class="hdr">{{ section.name }}</div>
        <div
          class="slide-tiles"
          :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }"
        >
          <button
            v-for="tile in section.tiles"
            :key="tile.index"
            type="button"
            class="sl"
            :class="{
              live: tile.index === live,
              'is-pending': tile.index === live && slot.isPending('sequence'),
              off: !tile.enabled,
            }"
            :data-index="tile.index"
            :disabled="!tile.enabled || !goTo"
            :style="{ '--g': tile.color }"
            :aria-current="tile.index === live ? 'true' : undefined"
            @click="go(tile.index)"
          >
            <span class="pic" :class="{ photo: tile.image }">
              <img v-if="tile.image" :src="tile.image" alt="" loading="lazy" draggable="false" />
              <span v-else class="pic-text">{{ tile.text || tile.label }}</span>
            </span>
            <span class="num">{{ tile.index + 1 }}</span>
            <span class="grp">
              {{ show === 'both' ? tile.label : tile.group || tile.label }}
            </span>
          </button>
        </div>
      </template>
    </div>
    <div v-if="widget.controls" class="transport">
      <button type="button" class="btn" @click="step('previous')">
        <DashIcon name="prev" />Previous
      </button>
      <button type="button" class="btn next" @click="step('next')">
        Next<DashIcon name="next" />
      </button>
    </div>
  </section>
</template>
