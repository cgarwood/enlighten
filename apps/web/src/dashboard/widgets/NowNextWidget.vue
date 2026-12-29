<script setup lang="ts">
/**
 * The slide on screen beside the next one. With a playlist bound, the last slide's "next" is
 * the playlist item that follows.
 */
import { computed } from 'vue';
import { assetUrl, type SequenceItem } from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';
import { nextItem, positionOf, useSequence } from './sequence.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const slot = props.ctx.slot('sequence');
const { state, items, deviceId, live, step } = useSequence(slot, props.ctx);
const playlist = useSequence(props.ctx.slot('playlist'), props.ctx);

interface Half {
  key: 'live' | 'next';
  label: string;
  image?: string | undefined;
  /** In place of a picture. */
  text: string;
  blank?: boolean;
  caption?: string | undefined;
  color?: string | undefined;
}

const slide = (item: SequenceItem) => ({
  image:
    item.image && deviceId.value && props.widget.show !== 'text'
      ? assetUrl(deviceId.value, item.image)
      : undefined,
  text: item.text || item.label,
  caption: item.group ?? item.label,
  color: item.color,
});

const current = computed<Half>(() => {
  const base = { key: 'live', label: 'On screen' } as const;
  if (live.value === null) return { ...base, text: 'Nothing on screen', blank: true };
  const item = items.value[live.value];
  // Some devices give the position but not the slides.
  return item ? { ...base, ...slide(item) } : { ...base, text: `Slide ${live.value + 1}` };
});

const following = computed<Half>(() => {
  const base = { key: 'next', label: 'Next' } as const;
  const item = nextItem(items.value, live.value);
  if (item) return { ...base, ...slide(item) };
  const last = live.value !== null && items.value.length > 0;
  const after = last ? nextItem(playlist.items.value, playlist.live.value) : undefined;
  if (after) {
    return { ...base, text: after.label, caption: 'Next in playlist', color: after.color };
  }
  return { ...base, text: last ? 'Last slide' : '—', blank: true };
});

const subtitle = computed(() => {
  if (live.value === null) return '';
  const count = items.value.filter((item) => !item.header).length || state.value?.count;
  return `Slide ${positionOf(items.value, live.value)}${count ? ` of ${count}` : ''}`;
});
</script>

<template>
  <section class="card nownext-w">
    <header v-if="widget.title || state?.title" class="phead">
      <div class="seq-title">
        <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
        <h2 v-if="state?.title">{{ state.title }}</h2>
      </div>
      <div v-if="subtitle" class="sub">{{ subtitle }}</div>
    </header>
    <div class="pair">
      <div v-for="half in [current, following]" :key="half.key" class="half" :class="half.key">
        <div class="label">{{ half.label }}</div>
        <div class="frame" :class="{ photo: half.image, blank: half.blank }">
          <img v-if="half.image" :src="half.image" :alt="half.text" draggable="false" />
          <span v-else class="pic-text">{{ half.text }}</span>
        </div>
        <div class="cap">
          <i v-if="half.color" :style="{ '--g': half.color }" />
          <span>{{ half.caption }}</span>
        </div>
      </div>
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
