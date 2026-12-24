<script setup lang="ts">
/**
 * A live picture from a `video` entity: H.264 through Media Source where the panel plays it,
 * JPEG stills otherwise (see lib/videoPlayer.ts). Always marked Delayed, since it is a second or
 * more behind the room; says when pictures stop, when the viewer limit is reached and why the
 * source is down. A tap fills the screen; another tap, or Close, goes back.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import { useEditBridge } from '../editing.ts';
import type { WidgetContext } from '../runtime.ts';
import { VideoPlayer, type PlayerFormat, type PlayerStatus } from '../../lib/videoPlayer.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const slot = props.ctx.slot('video');
const editing = !!useEditBridge();

const video = ref<HTMLVideoElement>();
const image = ref<HTMLImageElement>();
const status = ref<PlayerStatus>({ state: 'connecting' });
const lastFrame = ref(0);
const now = ref(Date.now());
const expanded = ref(false);

const title = computed(() => props.ctx.text('title') || slot.snapshot.value?.definition.name || '');
const fit = computed(() => (props.ctx.value('fit') === 'cover' ? 'cover' : 'contain'));
const staleAfterMs = computed(() => Number(props.ctx.value('stale_after', 3)) * 1000);
const showDelayed = computed(() => props.ctx.bool('delayed', true));
const canExpand = computed(() => props.ctx.bool('fullscreen', true));

const hasPicture = computed(() => lastFrame.value > 0);
const stale = computed(
  () =>
    hasPicture.value &&
    (status.value.state === 'stale' || now.value - lastFrame.value > staleAfterMs.value),
);
const staleFor = computed(() => Math.round((now.value - lastFrame.value) / 1000));

/** What to say over the picture, if anything. */
const notice = computed<{ text: string; tone: 'info' | 'warn' | 'error' } | undefined>(() => {
  const s = status.value;
  if (s.refused) {
    if (s.refused.reason === 'viewer-limit' || s.refused.reason === 'stream-limit') {
      return { text: `Viewer limit reached. ${s.refused.message}.`, tone: 'warn' };
    }
    return { text: s.refused.message, tone: 'error' };
  }
  if (s.state === 'error') return { text: s.reason ?? 'The video stopped', tone: 'error' };
  if (stale.value) return { text: `No new picture for ${staleFor.value} s`, tone: 'warn' };
  if (!hasPicture.value) {
    return { text: s.state === 'connecting' ? 'Connecting…' : 'Starting the video…', tone: 'info' };
  }
  return undefined;
});

let player: VideoPlayer | undefined;
function startPlayer() {
  player?.stop();
  player = undefined;
  lastFrame.value = 0;
  const id = slot.id.value;
  // The editor shows where the picture goes without making the server encode it.
  if (!id || editing || !video.value || !image.value || !slot.available.value) return;
  player = new VideoPlayer({
    entityId: id,
    video: video.value,
    image: image.value,
    format: (props.ctx.value('format') as PlayerFormat | undefined) ?? 'auto',
    onStatus: (s) => (status.value = s),
    onFrame: () => (lastFrame.value = Date.now()),
  });
  player.start();
}

let clock: number | undefined;
onMounted(() => {
  startPlayer();
  clock = window.setInterval(() => (now.value = Date.now()), 500);
});
onBeforeUnmount(() => {
  player?.stop();
  clearInterval(clock);
});
watch(
  () => [slot.id.value, slot.available.value, props.ctx.value('format')],
  () => startPlayer(),
);

function toggle() {
  if (canExpand.value) expanded.value = !expanded.value;
}
</script>

<template>
  <section class="card video-w" :class="{ 'is-expanded': expanded }">
    <div v-if="title && !expanded" class="label">{{ title }}</div>
    <div
      class="video-frame"
      :class="[`fit-${fit}`, { 'is-stale': stale }]"
      role="button"
      :aria-label="expanded ? 'Back to the dashboard' : `Show ${title || 'the video'} full screen`"
      @click="toggle"
    >
      <video
        v-show="status.format !== 'jpeg'"
        ref="video"
        muted
        playsinline
        autoplay
        disablepictureinpicture
      />
      <img v-show="status.format === 'jpeg'" ref="image" alt="" />
      <span v-if="showDelayed" class="video-tag">Delayed</span>
      <span v-if="expanded && title" class="video-title">{{ title }}</span>
      <p v-if="notice" class="video-notice" :class="`tone-${notice.tone}`" role="status">
        {{ notice.text }}
      </p>
      <button v-if="expanded" class="btn video-close" @click.stop="expanded = false">Close</button>
    </div>
  </section>
</template>
