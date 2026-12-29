<script setup lang="ts">
/**
 * A library, playlists or media bin, a level at a time. Folders open on tap, items fire on tap;
 * an item that is both (a presentation) opens on tap and fires from its ▶ button.
 */
import { computed, ref, watch } from 'vue';
import { assetUrl, type BrowseItem, type BrowseResult } from '@enlighten/core';
import { pickBreakpoint, type PerBreakpoint, type WidgetConfig } from '@enlighten/core/dashboard';
import { browse, live } from '../../lib/live.ts';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';
import { filterRows } from './sequence.ts';
import { formatClock } from './shared.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const slot = props.ctx.slot('browse');
const root = computed(() => (props.widget.root as string | undefined) ?? null);

const result = ref<BrowseResult | null>(null);
const loading = ref(false);
const error = ref<string | undefined>();
/** Where the widget is: survives a reconnect, so the operator isn't sent back to the top. */
const path = ref<string | null>(root.value);
let request = 0;
const term = ref('');

async function open(next: string | null) {
  const entityId = slot.id.value;
  if (entityId === undefined) return;
  const mine = ++request;
  loading.value = true;
  try {
    const answer = await browse(entityId, next);
    if (mine !== request) return;
    if (next !== path.value) term.value = '';
    result.value = answer;
    path.value = next;
    error.value = undefined;
  } catch (e) {
    if (mine !== request) return;
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (mine === request) loading.value = false;
  }
}

watch(
  () => [slot.id.value, slot.available.value, root.value] as const,
  ([id, available], old) => {
    if (id === undefined || !available) return;
    // A new entity or root starts over; coming back online re-reads where it was.
    const restart = old !== undefined && (old[0] !== id || old[2] !== root.value);
    void open(restart ? root.value : path.value);
  },
  { immediate: true },
);

const parent = computed(() => {
  const r = result.value;
  if (!r || r.parent === undefined || r.path === root.value) return undefined;
  return r.parent;
});

const deviceId = computed(() => slot.snapshot.value?.definition.deviceId);
const items = computed(() => filterRows(result.value?.items ?? [], term.value, (item) => item));
const pictures = computed(() => (result.value?.items ?? []).some((item) => item.image));
const columns = computed(() => {
  const own = pickBreakpoint(
    props.widget.columns as PerBreakpoint<number> | undefined,
    props.ctx.runtime.breakpoint.value,
  );
  return own ?? (props.ctx.runtime.breakpoint.value === 'phone' ? 2 : 3);
});
const image = (item: BrowseItem) =>
  item.image && deviceId.value ? assetUrl(deviceId.value, item.image) : undefined;

/** The item fired last, lit until the next read says what is live. */
const fired = ref<string | undefined>();
let reread: number | undefined;

async function fire(item: BrowseItem) {
  if (!(await props.ctx.confirmed())) return;
  fired.value = item.path;
  slot.send('browse', 'fire', { path: item.path });
  // Re-read so `active` follows what the device now shows.
  window.clearTimeout(reread);
  reread = window.setTimeout(() => {
    fired.value = undefined;
    void open(path.value);
  }, 800);
}

function tap(item: BrowseItem) {
  if (item.header) return;
  if (item.folder) void open(item.path);
  else if (item.fire) void fire(item);
}

/** Folders, presentations (open and fire), media and plain items each have their own icon. */
const icon = (item: BrowseItem) => {
  if (item.folder) return item.fire ? 'layers' : 'folder';
  return kind(item)?.icon ?? (item.image ? 'film' : 'present');
};

const KINDS = {
  video: { label: 'Video', icon: 'film' },
  image: { label: 'Still', icon: 'graphics' },
  audio: { label: 'Audio', icon: 'music' },
} as const;
const kind = (item: BrowseItem) => (item.media ? KINDS[item.media] : undefined);
const length = (item: BrowseItem) =>
  item.durationMs ? formatClock(Math.round(item.durationMs / 1000) * 1000) : undefined;
/** The end of a row: its second line and how long it plays. */
const rowDetail = (item: BrowseItem) => [item.detail, length(item)].filter(Boolean).join(' · ');

const lit = (item: BrowseItem) => item.active === true || item.path === fired.value;
// Read once so a disconnect shows as offline rather than as an error here.
const connected = computed(() => live.connection === 'connected');
</script>

<template>
  <section class="card browser-w">
    <header v-if="widget.title || parent !== undefined || result?.title" class="seq-head">
      <button
        v-if="parent !== undefined"
        type="button"
        class="btn back"
        aria-label="Back"
        @click="open(parent)"
      >
        <DashIcon name="left" />
      </button>
      <div class="seq-title">
        <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
        <b>{{ result?.title ?? '' }}</b>
      </div>
      <button
        type="button"
        class="btn ghost refresh"
        :class="{ spinning: loading }"
        aria-label="Refresh"
        @click="open(path)"
      >
        <DashIcon name="reset" />
      </button>
    </header>
    <label v-if="widget.search" class="search">
      <DashIcon name="search" />
      <input
        v-model="term"
        :placeholder="`Search ${result?.title ?? ''}`.trim()"
        autocomplete="off"
      />
    </label>
    <p v-if="error && connected" class="empty error">{{ error }}</p>
    <div
      v-else
      class="list scroll"
      :class="{ tiles: pictures }"
      :style="pictures ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined"
    >
      <p v-if="result && items.length === 0" class="empty">
        {{ term ? `Nothing matches “${term}”.` : 'Nothing here.' }}
      </p>
      <template v-for="item in items" :key="item.path">
        <div v-if="item.header" class="hdr">{{ item.label }}</div>
        <div
          v-else-if="pictures"
          class="sl"
          :class="{ live: lit(item) }"
          :style="{ '--g': item.color }"
        >
          <button
            type="button"
            class="tile-hit"
            :disabled="!item.folder && !item.fire"
            @click="tap(item)"
          >
            <span class="pic" :class="{ photo: image(item) }">
              <img v-if="image(item)" :src="image(item)" alt="" loading="lazy" draggable="false" />
              <span v-else class="pic-text">{{ item.label }}</span>
              <span v-if="kind(item)" class="media-tag kind">
                <DashIcon :name="kind(item)!.icon" />{{ kind(item)!.label }}
              </span>
              <span v-if="length(item)" class="media-tag len">{{ length(item) }}</span>
            </span>
            <span class="grp">{{ item.label }}</span>
          </button>
          <button
            v-if="item.folder && item.fire"
            type="button"
            class="fire"
            :aria-label="`Show ${item.label}`"
            @click="fire(item)"
          >
            <DashIcon name="play" />
          </button>
        </div>
        <div v-else class="row-wrap">
          <button
            type="button"
            class="row"
            :class="{ live: lit(item), plain: !item.folder && !item.fire }"
            :style="{ '--g': item.color }"
            :disabled="!item.folder && !item.fire"
            @click="tap(item)"
          >
            <DashIcon
              v-if="item.folder || item.fire"
              :name="icon(item)"
              :class="{ tinted: item.color }"
            />
            <span class="n">{{ item.label }}</span>
            <span v-if="lit(item)" class="livedot" />
            <span v-else-if="rowDetail(item)" class="k">{{ rowDetail(item) }}</span>
            <DashIcon v-else-if="item.folder && !item.fire" name="right" class="chev" />
          </button>
          <button
            v-if="item.folder && item.fire"
            type="button"
            class="btn fire"
            :aria-label="`Show ${item.label}`"
            @click="fire(item)"
          >
            <DashIcon name="play" />
          </button>
        </div>
      </template>
    </div>
  </section>
</template>
