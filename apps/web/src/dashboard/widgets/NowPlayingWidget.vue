<script setup lang="ts">
/**
 * A music player: artwork, track and artist, progress, transport and playlists. `layout: bar`
 * is the now-playing bar of apps/mockups/music.html: track, transport with shuffle and repeat
 * over a seek bar, and volume with where it plays.
 */
import { computed, ref } from 'vue';
import {
  assetUrl,
  clockValueAt,
  type ClockState,
  type NowPlayingState,
  type RepeatMode,
  type TransportState,
} from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';
import FaderControl from './FaderControl.vue';
import { formatClock, useNow } from './shared.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const track = props.ctx.slot('track');
const transport = props.ctx.slot('transport');
const clock = props.ctx.slot('clock');
const playlist = props.ctx.slot('playlist');
const volume = props.ctx.slot('volume');
const output = props.ctx.slot('output');
const now = useNow();

const bar = computed(() => props.widget.layout === 'bar');
const info = computed(() => track.state<NowPlayingState>('now-playing') ?? {});
const artwork = computed(() => {
  const deviceId = track.snapshot.value?.definition.deviceId;
  if (info.value.image && deviceId) return assetUrl(deviceId, info.value.image);
  return info.value.artworkUrl;
});
const state = computed(() => transport.state<TransportState>('transport'));
const playing = computed(() => {
  const pending = transport.pending('transport');
  if (pending === 'play') return true;
  if (pending === 'pause') return false;
  return state.value?.state === 'playing';
});
const actions = computed(
  () =>
    (
      transport.snapshot.value?.definition.capabilities.transport as
        { actions?: string[] } | undefined
    )?.actions ?? ['play', 'pause', 'next', 'previous'],
);

/** Where a drag on the seek bar is, 0–1, until it is let go. */
const seeking = ref<number | undefined>();
const position = computed(() => {
  const s = clock.state<ClockState>('clock');
  if (!s) return undefined;
  const duration = s.durationMs;
  const ms =
    seeking.value !== undefined && duration
      ? seeking.value * duration
      : Math.max(0, clockValueAt(s, now.value));
  const clamped = duration ? Math.min(ms, duration) : ms;
  return { ms: clamped, duration, fraction: duration ? clamped / duration : 0 };
});
const lists = computed(() =>
  playlist.state<{ selected: string | null; options: { id: string; label: string }[] }>(
    'source-select',
  ),
);
const where = computed(() => {
  const s = output.state<{ selected: string | null; options: { id: string; label: string }[] }>(
    'source-select',
  );
  const id = (output.pending('source-select') as string | undefined) ?? s?.selected;
  return s?.options.find((o) => o.id === id)?.label;
});
const showVolume = computed(
  () => volume.has('level') && (props.widget.volume ?? bar.value) !== false,
);
const note = computed(() => props.ctx.text('note'));

function send(action: string) {
  const target = action === 'play' || action === 'pause' ? action : undefined;
  transport.send(
    'transport',
    action,
    {},
    {
      target,
      confirmedBy: (s) => {
        const value = (s as { state: string }).state;
        return action === 'play'
          ? value === 'playing'
          : action === 'pause'
            ? value !== 'playing'
            : true;
      },
    },
  );
}

const shuffleOn = computed(() => {
  const pending = transport.pending('transport');
  return typeof pending === 'object' && pending !== null && 'shuffle' in pending
    ? (pending as { shuffle: boolean }).shuffle
    : state.value?.shuffle === true;
});
const repeatMode = computed<RepeatMode>(() => {
  const pending = transport.pending('transport');
  return typeof pending === 'object' && pending !== null && 'repeat' in pending
    ? (pending as { repeat: RepeatMode }).repeat
    : (state.value?.repeat ?? 'off');
});
const NEXT_REPEAT: Record<RepeatMode, RepeatMode> = { off: 'all', all: 'one', one: 'off' };

function toggleShuffle() {
  const on = !shuffleOn.value;
  transport.send(
    'transport',
    'shuffle',
    { on },
    { target: { shuffle: on }, confirmedBy: (s) => (s as TransportState).shuffle === on },
  );
}
function cycleRepeat() {
  const mode = NEXT_REPEAT[repeatMode.value];
  transport.send(
    'transport',
    'repeat',
    { mode },
    { target: { repeat: mode }, confirmedBy: (s) => (s as TransportState).repeat === mode },
  );
}

// --- seeking: tap or drag along the bar ---------------------------------------------------

const progressEl = ref<HTMLElement>();
const fractionAt = (event: PointerEvent) => {
  const rect = progressEl.value!.getBoundingClientRect();
  return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
};
const canSeek = computed(
  () => actions.value.includes('seek') && (position.value?.duration ?? 0) > 0,
);
function seekStart(event: PointerEvent) {
  if (!canSeek.value) return;
  progressEl.value!.setPointerCapture(event.pointerId);
  seeking.value = fractionAt(event);
}
function seekMove(event: PointerEvent) {
  if (seeking.value !== undefined) seeking.value = fractionAt(event);
}
function seekEnd(event: PointerEvent) {
  if (seeking.value === undefined) return;
  const fraction = fractionAt(event);
  seeking.value = undefined;
  const duration = position.value?.duration;
  if (!duration) return;
  transport.send('transport', 'seek', { ms: Math.round(fraction * duration) });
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
  <section class="card player" :class="{ bar }">
    <div v-if="widget.title && !bar" class="label">{{ ctx.text('title') }}</div>
    <div class="np">
      <div
        class="art"
        :style="artwork ? { backgroundImage: `url(${JSON.stringify(artwork)})` } : undefined"
      >
        <DashIcon v-if="!artwork" name="music" />
      </div>
      <div class="np-text">
        <b>{{ info.title ?? 'Nothing playing' }}</b>
        <span>{{ info.artist ?? '' }}</span>
      </div>
    </div>
    <div class="ctl">
      <div class="transport">
        <button
          v-if="bar && actions.includes('shuffle')"
          type="button"
          class="btn flat"
          :class="{ lit: shuffleOn, 'is-pending': transport.isPending('transport') }"
          :aria-label="shuffleOn ? 'Shuffle on' : 'Shuffle off'"
          :aria-pressed="shuffleOn"
          @click="toggleShuffle"
        >
          <DashIcon name="shuffle" />
        </button>
        <button
          v-if="actions.includes('previous')"
          type="button"
          class="btn tn"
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
          class="btn tn"
          aria-label="Next"
          @click="send('next')"
        >
          <DashIcon name="next" />
        </button>
        <button
          v-if="bar && actions.includes('repeat')"
          type="button"
          class="btn flat"
          :class="{ lit: repeatMode !== 'off' }"
          :aria-label="`Repeat ${repeatMode}`"
          @click="cycleRepeat"
        >
          <DashIcon name="repeat" />
          <span v-if="repeatMode === 'one'" class="one">1</span>
        </button>
      </div>
      <div v-if="position" class="seek">
        <span class="t">{{ formatClock(position.ms) }}</span>
        <div
          ref="progressEl"
          class="prog-hit"
          :class="{ seekable: canSeek }"
          @pointerdown="seekStart"
          @pointermove="seekMove"
          @pointerup="seekEnd"
          @pointercancel="seeking = undefined"
        >
          <div class="prog"><i :style="{ width: `${position.fraction * 100}%` }" /></div>
        </div>
        <span class="t">{{ position.duration ? formatClock(position.duration) : '' }}</span>
      </div>
    </div>
    <div v-if="bar && (showVolume || where || note)" class="side">
      <div v-if="showVolume" class="vol">
        <DashIcon name="volume" />
        <FaderControl :handle="volume" orientation="horizontal" />
      </div>
      <div v-if="where || note" class="where">
        <template v-if="where">Playing on {{ where }}</template>
        <template v-if="where && note"> · </template>
        <template v-if="note">{{ note }}</template>
      </div>
    </div>
    <div v-if="showVolume && !bar" class="vol">
      <DashIcon name="volume" />
      <FaderControl :handle="volume" orientation="horizontal" />
    </div>
    <div v-if="!bar && widget.playlists !== false && lists?.options.length" class="lists scroll">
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
