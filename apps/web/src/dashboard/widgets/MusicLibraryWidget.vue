<script setup lang="ts">
/**
 * Music to pick from, laid out like a music app (apps/mockups/music.html): on the left the
 * sources, search and the top level (playlists); on the right the open playlist with its tracks,
 * or the search results. Tapping a track plays it; the play button plays the whole playlist.
 *
 * Works with any `browse` entity in the shared music shape (see core's browse.ts): Spotify, a
 * ProPresenter audio bin, the simulator. When the widget is narrow it shows one side at a time.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  assetUrl,
  type BrowseItem,
  type BrowseResult,
  type EntityId,
  type EntitySnapshot,
} from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import { browse, live, sendCommand } from '../../lib/live.ts';
import DashIcon from '../DashIcon.vue';
import { unavailableReason, type WidgetContext } from '../runtime.ts';
import { formatClock } from './shared.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
/** Below this width (the CSS's container query too) one side shows at a time. */
const NARROW_PX = 620;

interface Source {
  entity: string;
  title?: string | undefined;
}

const sources = computed<Source[]>(() => {
  const list = props.widget.sources as Source[] | undefined;
  if (list?.length) return list;
  return props.widget.entity ? [{ entity: props.widget.entity }] : [];
});
const picked = ref(0);
const source = computed<Source | undefined>(() => sources.value[picked.value] ?? sources.value[0]);
const idOf = (s: Source | undefined): EntityId | undefined =>
  s ? props.ctx.runtime.resolve(s.entity) : undefined;
const entityId = computed(() => idOf(source.value));
const snapshot = computed(
  () =>
    (entityId.value ? live.entities.get(entityId.value) : undefined) as EntitySnapshot | undefined,
);
const available = computed(() => unavailableReason(entityId.value) === undefined);
const reason = computed(() => unavailableReason(entityId.value));
const deviceId = computed(() => snapshot.value?.definition.deviceId);
const titleOf = (s: Source) => {
  const id = idOf(s);
  return s.title ?? (id ? live.entities.get(id)?.definition.name : undefined) ?? s.entity;
};

const top = ref<BrowseResult | null>(null);
const level = ref<BrowseResult | null>(null);
/** The open level's path; undefined before anything is open. */
const openPath = ref<string | null | undefined>();
const results = ref<BrowseResult | null>(null);
const term = ref('');
const error = ref<string | undefined>();
const loading = ref(false);
const searching = ref(false);
let topRequest = 0;
let levelRequest = 0;
let searchRequest = 0;

const searchable = computed(
  () => props.widget.search !== false && (top.value?.search ?? level.value?.search) !== undefined,
);
const placeholder = computed(
  () => (top.value?.search ?? level.value?.search)?.placeholder ?? 'Search',
);
const query = computed(() => term.value.trim());

function failed(e: unknown) {
  error.value = e instanceof Error ? e.message : String(e);
}

/** Open the first playlist once the top level is read, when there is room to show it. */
let openFirst = false;
const root = ref<HTMLElement>();

async function loadTop() {
  const id = entityId.value;
  if (!id) return;
  const mine = ++topRequest;
  loading.value = true;
  try {
    const answer = await browse(id, null);
    if (mine !== topRequest) return;
    top.value = answer;
    error.value = undefined;
    if (openFirst && openPath.value === undefined) {
      openFirst = false;
      const first = answer.items.find((i) => i.folder && !i.header);
      const wide = (root.value?.clientWidth ?? 0) > NARROW_PX;
      if (first && wide) void open(first.path);
    }
  } catch (e) {
    if (mine === topRequest) failed(e);
  } finally {
    if (mine === topRequest) loading.value = false;
  }
}

async function open(path: string | null) {
  const id = entityId.value;
  if (!id) return;
  const mine = ++levelRequest;
  try {
    const answer = await browse(id, path);
    if (mine !== levelRequest) return;
    level.value = answer;
    openPath.value = path;
    error.value = undefined;
  } catch (e) {
    if (mine === levelRequest) failed(e);
  }
}

function choose(item: BrowseItem) {
  term.value = '';
  results.value = null;
  void open(item.path);
}

async function search(words: string) {
  const id = entityId.value;
  if (!id) return;
  const mine = ++searchRequest;
  searching.value = true;
  try {
    const answer = await browse(id, openPath.value ?? null, words);
    if (mine !== searchRequest) return;
    results.value = answer;
    error.value = undefined;
  } catch (e) {
    if (mine === searchRequest) failed(e);
  } finally {
    if (mine === searchRequest) searching.value = false;
  }
}

let searchTimer: number | undefined;
watch(query, (words) => {
  window.clearTimeout(searchTimer);
  if (!words) {
    searchRequest++;
    results.value = null;
    searching.value = false;
    return;
  }
  searchTimer = window.setTimeout(() => void search(words), 350);
});

/** Read again what is shown, so the playing track and playlist follow the player. */
function refresh() {
  if (!entityId.value || !available.value) return;
  void loadTop();
  if (openPath.value !== undefined) void open(openPath.value);
  if (query.value) void search(query.value);
}

/** The source last read, so coming back online re-reads where it was instead of starting over. */
let loadedFor: EntityId | undefined;
watch(
  () => [entityId.value, available.value] as const,
  ([id, online]) => {
    if (id === undefined || !online) return;
    if (id === loadedFor) {
      refresh();
      return;
    }
    loadedFor = id;
    top.value = null;
    level.value = null;
    results.value = null;
    openPath.value = undefined;
    term.value = '';
    openFirst = true;
    void loadTop();
  },
  { immediate: true },
);

// A player that reports what it plays (Spotify): follow track changes.
const playingKey = computed(() => {
  const state = snapshot.value?.state as
    { 'now-playing'?: { title?: string }; transport?: { state?: string } } | undefined;
  return `${state?.['now-playing']?.title ?? ''}|${state?.transport?.state ?? ''}`;
});
let followTimer: number | undefined;
watch(playingKey, () => {
  window.clearTimeout(followTimer);
  followTimer = window.setTimeout(refresh, 600);
});
onBeforeUnmount(() => {
  window.clearTimeout(searchTimer);
  window.clearTimeout(followTimer);
  window.clearTimeout(rereadTimer);
});

// --- playing --------------------------------------------------------------------------------

/** The item played last, lit until the next read says what plays. */
const fired = ref<string | undefined>();
let rereadTimer: number | undefined;

async function play(path: string) {
  const id = entityId.value;
  if (!id || !(await props.ctx.confirmed())) return;
  fired.value = path;
  sendCommand({ entityId: id, capability: 'browse', action: 'fire', params: { path } });
  window.clearTimeout(rereadTimer);
  rereadTimer = window.setTimeout(() => {
    fired.value = undefined;
    refresh();
  }, 900);
}

const transportState = computed(
  () => (snapshot.value?.state as { transport?: { state?: string } } | undefined)?.transport?.state,
);
/** The open playlist is the one playing. */
const levelPlaying = computed(
  () =>
    transportState.value === 'playing' &&
    (level.value?.items.some((i) => i.active) ||
      top.value?.items.some((i) => i.active && i.path === openPath.value)) === true,
);
function playLevel() {
  const id = entityId.value;
  const path = level.value?.path;
  if (!id || !path) return;
  if (levelPlaying.value && snapshot.value?.definition.capabilities.transport) {
    sendCommand({ entityId: id, capability: 'transport', action: 'pause', params: {} });
    return;
  }
  void play(path);
}

// --- drawing --------------------------------------------------------------------------------

const lit = (item: BrowseItem) => item.active === true || item.path === fired.value;
const image = (path: string | undefined) =>
  path && deviceId.value ? assetUrl(deviceId.value, path) : undefined;
/** A colour of its own for an item without a picture, from its name. */
const hue = (label: string) => {
  let h = 0;
  for (const c of label) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
};
const artStyle = (item: { label?: string; title?: string; image?: string | undefined }) => {
  const url = image(item.image);
  return url
    ? { backgroundImage: `url(${JSON.stringify(url)})` }
    : { '--h': String(hue(item.label ?? item.title ?? '')) };
};
const duration = (item: BrowseItem) =>
  item.durationMs !== undefined ? formatClock(item.durationMs) : '';

const leftItems = computed(() => top.value?.items ?? []);
const shown = computed(() => (query.value ? results.value : level.value));
/** Rows of the main side: tracks, folders, and section headings. */
const mainRows = computed(() => {
  const items = shown.value?.items ?? [];
  const rows: (
    | { kind: 'section'; label: string; key: string }
    | { kind: 'cards'; items: BrowseItem[]; key: string }
    | { kind: 'track'; item: BrowseItem; n: number }
    | { kind: 'folder'; item: BrowseItem }
  )[] = [];
  let group: string | undefined;
  let n = 0;
  for (const item of items) {
    if (item.header) {
      rows.push({ kind: 'section', label: item.label, key: item.path });
      continue;
    }
    if (item.group !== undefined && item.group !== group) {
      group = item.group;
      n = 0;
      rows.push({ kind: 'section', label: item.group, key: `g:${item.group}` });
    }
    if (item.folder) {
      // In search results, playlists are cards side by side.
      const last = rows.at(-1);
      if (query.value) {
        if (last?.kind === 'cards') last.items.push(item);
        else rows.push({ kind: 'cards', items: [item], key: `c:${item.path}` });
      } else rows.push({ kind: 'folder', item });
      continue;
    }
    rows.push({ kind: 'track', item, n: ++n });
  }
  return rows;
});
const back = computed(() => {
  const parent = level.value?.parent;
  return !query.value && parent !== undefined && parent !== null ? parent : undefined;
});
/** Narrow: which side shows. */
const opened = computed(() => query.value !== '' || openPath.value !== undefined);
const connected = computed(() => live.connection === 'connected');
</script>

<template>
  <div ref="root" class="music-w" :class="{ opened }">
    <section class="card lists-side">
      <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
      <div v-if="sources.length > 1" class="seg even">
        <button
          v-for="(s, i) in sources"
          :key="s.entity"
          type="button"
          class="btn"
          :class="{ active: s === source }"
          @click="picked = i"
        >
          {{ titleOf(s) }}
        </button>
      </div>
      <label v-if="searchable" class="search">
        <DashIcon name="search" />
        <input v-model="term" :placeholder="placeholder" autocomplete="off" />
        <button v-if="term" type="button" class="clear" aria-label="Clear" @click="term = ''">
          <DashIcon name="x" />
        </button>
      </label>
      <p v-if="!available" class="empty">{{ reason }}</p>
      <div v-else class="lists scroll">
        <template v-for="item in leftItems" :key="item.path">
          <div v-if="item.header" class="hdr">{{ item.label }}</div>
          <button
            v-else
            type="button"
            class="pl"
            :class="{ sel: item.path === openPath && !query, playing: lit(item) }"
            :disabled="!item.folder && !item.fire"
            @click="item.folder ? choose(item) : play(item.path)"
          >
            <span class="art" :style="artStyle(item)">
              <DashIcon v-if="!image(item.image)" :name="item.folder ? 'music' : 'play'" />
            </span>
            <span class="txt">
              <b>{{ item.label }}</b>
              <span v-if="item.detail">{{ item.detail }}</span>
            </span>
          </button>
        </template>
        <p v-if="top && leftItems.length === 0" class="empty">Nothing here.</p>
      </div>
    </section>

    <section class="card main-side">
      <p v-if="!available" class="empty">{{ reason }}</p>
      <p v-else-if="error && connected" class="empty error">{{ error }}</p>
      <template v-else-if="shown">
        <header class="head">
          <button
            type="button"
            class="btn ghost back"
            :class="{ narrow: back === undefined }"
            aria-label="Back"
            @click="back !== undefined ? open(back) : ((openPath = undefined), (term = ''))"
          >
            <DashIcon name="left" />
          </button>
          <span v-if="!query" class="art big" :style="artStyle(shown)">
            <DashIcon v-if="!image(shown.image)" name="music" />
          </span>
          <div class="grow">
            <div class="kind">{{ shown.kind ?? (query ? 'Search' : titleOf(source!)) }}</div>
            <h2>{{ shown.title }}</h2>
            <div v-if="shown.detail" class="meta">{{ shown.detail }}</div>
          </div>
          <button
            v-if="!query && shown.fire"
            type="button"
            class="btn solid play"
            :aria-label="levelPlaying ? 'Pause' : 'Play all'"
            @click="playLevel"
          >
            <DashIcon :name="levelPlaying ? 'pause' : 'play'" />
          </button>
        </header>
        <div class="tracks scroll" :class="{ dim: searching || loading }">
          <template
            v-for="row in mainRows"
            :key="row.kind === 'track' || row.kind === 'folder' ? row.item.path : row.key"
          >
            <div v-if="row.kind === 'section'" class="sect">{{ row.label }}</div>
            <div v-else-if="row.kind === 'cards'" class="cards">
              <button
                v-for="item in row.items"
                :key="item.path"
                type="button"
                class="pl card-pl"
                :class="{ playing: lit(item) }"
                @click="choose(item)"
              >
                <span class="art" :style="artStyle(item)">
                  <DashIcon v-if="!image(item.image)" name="music" />
                </span>
                <span class="txt">
                  <b>{{ item.label }}</b>
                  <span v-if="item.detail">{{ item.detail }}</span>
                </span>
              </button>
            </div>
            <button
              v-else-if="row.kind === 'folder'"
              type="button"
              class="pl"
              :class="{ playing: lit(row.item) }"
              @click="choose(row.item)"
            >
              <span class="art" :style="artStyle(row.item)">
                <DashIcon v-if="!image(row.item.image)" name="folder" />
              </span>
              <span class="txt">
                <b>{{ row.item.label }}</b>
                <span v-if="row.item.detail">{{ row.item.detail }}</span>
              </span>
              <DashIcon name="right" class="chev" />
            </button>
            <button
              v-else
              type="button"
              class="tr"
              :class="{ on: lit(row.item) }"
              :disabled="!row.item.fire"
              @click="play(row.item.path)"
            >
              <span class="no">
                <DashIcon v-if="lit(row.item) && transportState !== 'paused'" name="audio" />
                <template v-else>{{ row.n }}</template>
              </span>
              <span class="ti">{{ row.item.label }}</span>
              <span class="ar">{{ row.item.detail ?? '' }}</span>
              <span class="len">{{ duration(row.item) }}</span>
            </button>
          </template>
          <p v-if="mainRows.length === 0" class="empty">
            {{ query ? 'Nothing found. Try an artist or a song title.' : 'Nothing here.' }}
          </p>
        </div>
      </template>
      <p v-else-if="query && searching" class="empty">Searching…</p>
      <p v-else class="empty">Pick a playlist.</p>
    </section>
  </div>
</template>
