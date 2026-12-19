<script setup lang="ts">
/** A music player: artwork, track and artist, progress, transport and playlists. */
import { computed } from 'vue';
import { clockValueAt, type ClockState } from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';
import { formatClock, useNow } from './shared.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const track = props.ctx.slot('track');
const transport = props.ctx.slot('transport');
const clock = props.ctx.slot('clock');
const playlist = props.ctx.slot('playlist');
const now = useNow();

const info = computed(
  () => track.state<{ title?: string; artist?: string; artworkUrl?: string }>('now-playing') ?? {},
);
const playing = computed(() => {
  const pending = transport.pending('transport');
  if (pending === 'play') return true;
  if (pending === 'pause') return false;
  return transport.state<{ state: string }>('transport')?.state === 'playing';
});
const actions = computed(
  () =>
    (
      transport.snapshot.value?.definition.capabilities.transport as
        { actions?: string[] } | undefined
    )?.actions ?? ['play', 'pause', 'next', 'previous'],
);
const position = computed(() => {
  const state = clock.state<ClockState>('clock');
  if (!state) return undefined;
  const ms = Math.max(0, clockValueAt(state, now.value));
  const duration = state.durationMs;
  return { ms, duration, fraction: duration ? Math.min(1, ms / duration) : 0 };
});
const lists = computed(() =>
  playlist.state<{ selected: string | null; options: { id: string; label: string }[] }>(
    'source-select',
  ),
);

function send(action: string) {
  const target = action === 'play' || action === 'pause' ? action : undefined;
  transport.send(
    'transport',
    action,
    {},
    {
      target,
      confirmedBy: (s) => {
        const state = (s as { state: string }).state;
        return action === 'play'
          ? state === 'playing'
          : action === 'pause'
            ? state !== 'playing'
            : true;
      },
    },
  );
}
function choose(id: string) {
  playlist.send(
    'source-select',
    'select',
    { option: id },
    {
      target: id,
      confirmedBy: (s) => (s as { selected: string | null }).selected === id,
    },
  );
}
</script>

<template>
  <section class="card player">
    <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
    <div class="np">
      <div
        class="art"
        :style="
          info.artworkUrl
            ? { backgroundImage: `url(${JSON.stringify(info.artworkUrl)})` }
            : undefined
        "
      >
        <DashIcon v-if="!info.artworkUrl" name="music" />
      </div>
      <div>
        <b>{{ info.title ?? 'Nothing playing' }}</b>
        <span>{{ info.artist ?? '' }}</span>
      </div>
    </div>
    <div v-if="position">
      <div class="prog"><i :style="{ width: `${position.fraction * 100}%` }" /></div>
      <div class="times">
        <span>{{ formatClock(position.ms) }}</span>
        <span v-if="position.duration">{{ formatClock(position.duration) }}</span>
      </div>
    </div>
    <div class="transport">
      <button
        v-if="actions.includes('previous')"
        type="button"
        class="btn"
        aria-label="Previous"
        @click="send('previous')"
      >
        <DashIcon name="prev" />
      </button>
      <button
        type="button"
        class="btn solid pp"
        :class="{ 'is-pending': transport.isPending('transport') }"
        :aria-label="playing ? 'Pause' : 'Play'"
        @click="send(playing ? 'pause' : 'play')"
      >
        <DashIcon :name="playing ? 'pause' : 'play'" />
      </button>
      <button
        v-if="actions.includes('next')"
        type="button"
        class="btn"
        aria-label="Next"
        @click="send('next')"
      >
        <DashIcon name="next" />
      </button>
    </div>
    <div v-if="widget.playlists !== false && lists?.options.length" class="lists scroll">
      <div class="label">Playlists</div>
      <button
        v-for="option in lists.options"
        :key="option.id"
        type="button"
        class="btn"
        :class="{ active: option.id === (playlist.pending('source-select') ?? lists.selected) }"
        @click="choose(option.id)"
      >
        <DashIcon name="list" />{{ option.label }}
      </button>
    </div>
  </section>
</template>
