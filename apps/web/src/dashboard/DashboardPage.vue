<script setup lang="ts">
/**
 * Shows one dashboard full screen: the navigation rail (or bottom bar on phones), the title
 * bar and the current page's grid, with the standby and lock screens, help and a preset's
 * progress over them. Loads the theme's stylesheets, applies its tokens, and refetches when the server
 * says the config changed.
 *
 * With `preview`, it shows a dashboard the visual editor hands it instead, at the editor's
 * frame width, with the editor choosing the page and whether standby or lock shows.
 */
import { computed, onBeforeUnmount, onMounted, provide, ref, watch, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  breakpointFor,
  evaluateBoolean,
  pickBreakpoint,
  refResolver,
  tokenValue,
  evaluateValue,
  type Breakpoint,
  type ResolvedDashboard,
  type ShellButton,
} from '@enlighten/core/dashboard';
import { api, ApiError } from '../lib/api.ts';
import { auth } from '../lib/auth.ts';
import { live, subscribe } from '../lib/live.ts';
import ChecklistOverlay from './ChecklistOverlay.vue';
import DashIcon from './DashIcon.vue';
import { useFeedback } from './feedback.ts';
import GridLayout from './GridLayout.vue';
import GuideOverlay from './GuideOverlay.vue';
import HelpOverlay from './HelpOverlay.vue';
import LockScreen from './LockScreen.vue';
import {
  RUNTIME,
  roomEntities,
  roomOf,
  runActions,
  viewOf,
  type DashboardRuntime,
} from './runtime.ts';
import { useScreens } from './screens.ts';
import { useSequencer } from './sequence.ts';
import SequenceOverlay from './SequenceOverlay.vue';
import StandbyScreen from './StandbyScreen.vue';
import './dashboard.css';

export interface DashboardPreview {
  dashboard: ResolvedDashboard;
  page: string | undefined;
  width: number;
  screen: 'page' | 'standby' | 'lock';
}
const props = defineProps<{ preview?: DashboardPreview | undefined }>();
const emit = defineEmits<{ navigate: [page: string] }>();

const route = useRoute();
const router = useRouter();
const dashboardId = computed(() => props.preview?.dashboard.id ?? String(route.params.dashboard));
const dashboard = ref<ResolvedDashboard>();
const error = ref<string>();
watch(
  () => props.preview?.dashboard,
  (preview) => {
    if (preview) dashboard.value = preview;
  },
  { immediate: true },
);

/**
 * After an outage the browser may send the request down an old connection that is dead too, so
 * it gets a time limit, and is repeated while the live connection says the server is there.
 */
const LOAD_TIMEOUT_MS = 5_000;
const LOAD_RETRY_MS = 2_000;
let loads = 0;
let loadUnanswered = false;
let retryTimer: number | undefined;
onBeforeUnmount(() => {
  loads++;
  window.clearTimeout(retryTimer);
});
async function load() {
  if (props.preview) return;
  window.clearTimeout(retryTimer);
  const mine = ++loads;
  try {
    const loaded = await api.dashboard(dashboardId.value, AbortSignal.timeout(LOAD_TIMEOUT_MS));
    if (mine !== loads) return;
    dashboard.value = loaded;
    error.value = undefined;
    loadUnanswered = false;
  } catch (e) {
    if (mine !== loads) return;
    // An answer such as "not found" is final; no answer isn't.
    loadUnanswered = !(e instanceof ApiError);
    if (loadUnanswered && live.connection === 'connected') {
      retryTimer = window.setTimeout(() => void load(), LOAD_RETRY_MS);
    }
    // Keep showing the last version if a refetch fails; only say so when there is nothing.
    if (!dashboard.value) error.value = e instanceof Error ? e.message : String(e);
  }
}
watch(
  dashboardId,
  () => {
    if (props.preview) return;
    dashboard.value = undefined;
    void load();
  },
  { immediate: true },
);
watch(
  () => live.dashboardsVersion,
  () => void load(),
);
watch(
  () => live.connection,
  (connection) => {
    if (connection === 'connected' && loadUnanswered) void load();
  },
);
watch(
  () => dashboard.value?.entities,
  (entities) => entities && subscribe(entities),
  { immediate: true },
);

// ---------- Screen size ----------

const windowWidth = ref(window.innerWidth);
const width = computed(() => props.preview?.width ?? windowWidth.value);
const onResize = () => (windowWidth.value = window.innerWidth);
onMounted(() => window.addEventListener('resize', onResize));
onBeforeUnmount(() => window.removeEventListener('resize', onResize));
const breakpoint = computed<Breakpoint>(() =>
  breakpointFor(width.value, dashboard.value?.breakpoints),
);

// ---------- Runtime for widgets ----------

const resolve = computed(() =>
  dashboard.value ? refResolver(dashboard.value.refs) : () => undefined,
);
const reported = new Set<string>();
const confirmRequest = ref<{ message: string; done: (ok: boolean) => void }>();

const pageScope = {
  entity: (ref: string) => viewOf(resolve.value(ref)),
  room: (ref: string) => roomOf(resolve.value(ref)),
  roomEntities,
  self: null,
  slots: {},
  onError: (message: string) => runtime.report(message),
};
const screens = useScreens(dashboard, pageScope);

const runtime: DashboardRuntime = {
  dashboard: dashboard as never,
  breakpoint,
  resolve: (ref) => resolve.value(ref),
  navigate: (page) => {
    screens.closeStandby();
    if (props.preview) emit('navigate', page);
    else void router.push(`/d/${dashboardId.value}/${page}`);
  },
  run: (actions, entity) => runActions(runtime, actions, entity),
  standby: () => screens.openStandby(),
  lock: () => screens.lock(),
  help: (topic) => openHelp(topic),
  overview: (room) => {
    if (props.preview) return;
    void router.push({
      path: room ? `/overview/${room}` : '/overview',
      query: { back: route.fullPath },
    });
  },
  guide: (topic, done) => (guideShown.value = { topic, done }),
  startSequence: (request) => void sequencer.start(request),
  followSequence: (request) => sequencer.follow(request),
  confirm: (message) =>
    new Promise((done) => {
      confirmRequest.value?.done(false);
      confirmRequest.value = { message, done };
    }),
  report(message) {
    if (reported.has(message)) return;
    reported.add(message);
    console.warn(`Dashboard: ${message}`);
  },
};
provide(RUNTIME, runtime);
const sequencer = useSequencer(runtime, pageScope);

function answer(ok: boolean) {
  confirmRequest.value?.done(ok);
  confirmRequest.value = undefined;
}

// ---------- Pages ----------
const pages = computed(() =>
  (dashboard.value?.pages ?? []).filter((p) => evaluateBoolean(p.visibility, pageScope) ?? true),
);
const navPages = computed(() => pages.value.filter((p) => p.nav));
const page = computed(() => {
  const all = dashboard.value?.pages ?? [];
  const wanted = props.preview
    ? (props.preview.page ?? dashboard.value?.home)
    : route.params.page
      ? String(route.params.page)
      : dashboard.value?.home;
  return all.find((p) => p.id === wanted) ?? pages.value[0];
});

const nav = computed(() => {
  const chosen = pickBreakpoint(dashboard.value?.shell.nav, breakpoint.value) ?? 'rail';
  // A rail doesn't fit beside a phone layout; use the bottom bar unless told otherwise.
  const explicitPhone =
    typeof dashboard.value?.shell.nav === 'object' && dashboard.value.shell.nav.phone !== undefined;
  return breakpoint.value === 'phone' && chosen === 'rail' && !explicitPhone ? 'bottom' : chosen;
});

// ---------- Theme ----------

const tokens = computed(() => {
  const out: Record<string, string> = {};
  const all = {
    ...dashboard.value?.theme.tokens,
    ...dashboard.value?.tokens,
    ...page.value?.tokens,
  };
  for (const [name, value] of Object.entries(all)) out[`--${name}`] = String(tokenValue(value));
  if (page.value?.color) out['--page-c'] = String(tokenValue(page.value.color));
  return out;
});

const assetUrl = (path: string) =>
  /^(https?:)?\/\//.test(path) || path.startsWith('/') ? path : `/api/dashboard-files/${path}`;

// Theme stylesheets go in <head> after the app's own, so their rules win.
const links: HTMLLinkElement[] = [];
watchEffect(() => {
  const theme = dashboard.value?.theme;
  for (const link of links.splice(0)) link.remove();
  if (!theme) return;
  const version = live.dashboardsVersion;
  for (const href of [...theme.fonts, ...theme.css.map((css) => `${assetUrl(css)}?v=${version}`)]) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.dashboardTheme = theme.id;
    document.head.append(link);
    links.push(link);
  }
});
onBeforeUnmount(() => {
  for (const link of links.splice(0)) link.remove();
});

// ---------- Title bar ----------

const time = ref('');
const date = ref('');
const tickClock = () => {
  const now = new Date();
  time.value = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  date.value = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
};
tickClock();
const clockTimer = window.setInterval(tickClock, 10_000);
onBeforeUnmount(() => window.clearInterval(clockTimer));

const isPerson = computed(() => auth.principal?.kind === 'user');
const connectionText = computed(() =>
  live.connection === 'connected'
    ? undefined
    : live.connection === 'connecting'
      ? 'Connecting…'
      : 'Reconnecting…',
);

/** Nothing else on screen says the connection is lost: the title bar is hidden or covered. */
const connectionNotice = computed(() =>
  standbyShown.value ||
  lockShown.value ||
  sequencer.visible.value ||
  !dashboard.value?.shell.title_bar
    ? connectionText.value
    : undefined,
);

// ---------- Standby, lock and presets ----------

const text = (value: unknown, fallback = '') => {
  const out = evaluateValue(value, pageScope);
  return out === undefined || out === null ? fallback : String(out);
};
/** Site and room for the standby and lock screens: standby's `name`/`room`, else the server's. */
const brandName = computed(() => text(dashboard.value?.standby?.name, live.site?.name ?? ''));
const brandRoom = computed(() =>
  text(
    dashboard.value?.standby?.room,
    dashboard.value?.room?.name ?? live.room?.name ?? dashboard.value?.title ?? '',
  ),
);
const logoUrl = computed(() => {
  const logo = dashboard.value?.standby?.logo ?? dashboard.value?.shell.logo;
  return logo ? assetUrl(logo) : undefined;
});

/** The rail button that opens standby; on by default when there is a standby screen. */
const standbyButton = computed<ShellButton | undefined>(() => {
  const standby = dashboard.value?.standby;
  if (!standby || standby.button === false) return undefined;
  const button = standby.button ?? { title: 'Standby', icon: 'power' };
  return (evaluateBoolean(button.visibility, pageScope) ?? true) ? button : undefined;
});
const lockButton = computed(
  () =>
    (props.preview ? dashboard.value?.lock !== undefined : screens.canLock.value) &&
    dashboard.value?.lock?.button !== false,
);

/** What became of the last shell button's commands. Its screen may be gone, so a notice says. */
const { pending: pressPending, failure: pressFailure, follow } = useFeedback();
const pressed = ref('');

/** A standby link or the rail's standby button: confirm, run its actions. */
async function press(button: ShellButton, then?: () => void) {
  if (button.confirm) {
    const title = text(button.title);
    const question =
      typeof button.confirm === 'string' ? button.confirm : title ? `${title}?` : 'Are you sure?';
    if (!(await runtime.confirm(question))) return;
  }
  if (button.tap) {
    pressed.value = text(button.title);
    follow(runtime.run(button.tap));
  }
  then?.();
}

// ---------- Help ----------

/** The open help topic; undefined while help is closed. */
const helpTopic = ref<string>();
const help = computed(() => dashboard.value?.help);

/** Open at `topic`, else the page's own topic, else one that names the page, else the first. */
function openHelp(topic?: string) {
  const topics = help.value?.topics;
  if (!topics?.length) return;
  const pageId = page.value?.id ?? '';
  helpTopic.value =
    [topic, page.value?.help].find((id) => id && topics.some((t) => t.id === id)) ??
    topics.find((t) => t.pages.includes(pageId))?.id ??
    topics[0]!.id;
}
/** A guide opened from a widget, e.g. a checklist item's How to. */
const guideShown = ref<{ topic: string; done?: (() => void) | undefined }>();
function finishGuide() {
  guideShown.value?.done?.();
  guideShown.value = undefined;
}
// A lock covers help; don't leave it open underneath.
watch(
  () => screens.locked.value,
  (locked) => locked && (helpTopic.value = guideShown.value = undefined),
);

const sequence = computed(() => sequencer.current.value);
const standbyShown = computed(
  () =>
    !!dashboard.value?.standby &&
    (props.preview ? props.preview.screen === 'standby' : screens.standbyOpen.value),
);
/** The lock screen shows; in the editor, only when it asks for it. */
const lockShown = computed(() =>
  props.preview ? props.preview.screen === 'lock' : screens.locked.value,
);
/** Something covers the page: its controls must not take focus or taps. */
const covered = computed(
  () =>
    standbyShown.value ||
    lockShown.value ||
    sequencer.visible.value ||
    helpTopic.value !== undefined ||
    guideShown.value !== undefined,
);
/**
 * A script that waits for someone, whichever panel started it: without this, leaving its list (or
 * reloading the panel) would leave the room half on with nothing to say why.
 */
const waiting = computed(() => {
  if (props.preview || sequencer.visible.value || lockShown.value) return undefined;
  for (const entityId of dashboard.value?.entities ?? []) {
    const entity = live.entities.get(entityId);
    const run = entity?.state.run;
    if (run?.state !== 'running') continue;
    const step = run.steps.find((s) => s.status === 'todo' && !s.optional);
    if (step) return { entityId, title: entity!.definition.name, step: step.title };
  }
  return undefined;
});
/** In the title bar where there is one, else over the screen. */
const waitingInBar = computed(() => !standbyShown.value && !!dashboard.value?.shell.title_bar);
function showWaiting() {
  const { entityId, title } = waiting.value!;
  if (sequence.value?.entityId === entityId) sequencer.show();
  else sequencer.follow({ entityId, title, join: true });
}

const sequenceChip = computed(() => {
  const s = sequence.value;
  if (!s || s.state !== 'running' || sequencer.visible.value) return undefined;
  if (waiting.value) return undefined;
  const finished = s.steps.filter((step) => step.status === 'done' || step.status === 'failed');
  return `Starting: ${s.title} · ${finished.length}/${s.steps.length}`;
});

// Going to a page closes standby, whichever way it happens.
watch(
  () => route.params.page,
  () => screens.closeStandby(),
);
</script>

<template>
  <div v-if="error" class="grid min-h-full place-items-center p-8 text-center text-ink-300">
    <div>
      <p class="mb-4">{{ error }}</p>
      <RouterLink to="/" class="text-accent">Back</RouterLink>
    </div>
  </div>
  <div
    v-else-if="dashboard && page"
    class="dash"
    :class="[
      `nav-${nav}`,
      `bp-${breakpoint}`,
      `theme-${dashboard.theme.id}`,
      `page-${page.id}`,
      { 'is-standby': standbyShown, 'is-locked': lockShown, editing: !!preview },
    ]"
    :style="{ ...tokens, colorScheme: dashboard.theme.colorScheme }"
  >
    <nav v-if="nav === 'rail'" class="rail" :inert="covered">
      <button
        v-if="dashboard.shell.logo && dashboard.standby"
        type="button"
        class="logo"
        title="Standby"
        @click="screens.openStandby()"
      >
        <img
          :src="assetUrl(dashboard.shell.logo)"
          alt=""
          @error="($event.target as HTMLElement).style.display = 'none'"
        />
      </button>
      <RouterLink v-else-if="dashboard.shell.logo" class="logo" :to="`/d/${dashboard.id}`">
        <img
          :src="assetUrl(dashboard.shell.logo)"
          alt=""
          @error="($event.target as HTMLElement).style.display = 'none'"
        />
      </RouterLink>
      <a
        v-for="p in navPages"
        :key="p.id"
        class="nav"
        :class="{ active: p.id === page.id }"
        :style="p.color ? { '--c': String(tokenValue(p.color)) } : undefined"
        :href="`/d/${dashboard.id}/${p.id}`"
        @click.prevent="runtime.navigate(p.id)"
      >
        <DashIcon :name="p.icon" /><span>{{ p.title }}</span>
      </a>
      <div class="spacer" />
      <RouterLink v-if="isPerson && !preview" class="nav small" to="/">
        <DashIcon name="left" /><span>Exit</span>
      </RouterLink>
      <button v-if="lockButton" type="button" class="nav small" @click="screens.lock()">
        <DashIcon name="lock" /><span>Lock</span>
      </button>
      <button
        v-if="standbyButton"
        type="button"
        class="nav small"
        :class="{ tinted: standbyButton.color }"
        :style="
          standbyButton.color ? { '--c': String(tokenValue(text(standbyButton.color))) } : undefined
        "
        @click="press(standbyButton, screens.openStandby)"
      >
        <DashIcon :name="text(standbyButton.icon, 'power')" /><span>{{
          text(standbyButton.title)
        }}</span>
      </button>
    </nav>

    <div class="main" :inert="covered">
      <header v-if="dashboard.shell.title_bar" class="topbar">
        <h1>{{ page.title }}</h1>
        <span class="where">{{ dashboard.room?.name ?? live.room?.name ?? dashboard.title }}</span>
        <div class="grow" />
        <span v-if="connectionText" class="conn"
          ><span class="dot warn" />{{ connectionText }}</span
        >
        <button
          v-if="waiting && waitingInBar"
          type="button"
          class="conn waiting-for-you"
          @click="showWaiting"
        >
          <DashIcon name="user" /><span>Waiting for you: {{ waiting.step }}</span>
        </button>
        <button v-if="sequenceChip" type="button" class="conn progress" @click="sequencer.show()">
          <span class="spin" />{{ sequenceChip }}
        </button>
        <button
          v-if="help?.button"
          type="button"
          class="help-btn"
          :aria-label="help.title"
          @click="openHelp()"
        >
          <DashIcon name="help" />
        </button>
        <span v-if="dashboard.shell.clock" class="clock">{{ time }}</span>
      </header>
      <main
        class="content"
        :class="{
          scrolls:
            (pickBreakpoint(page.rows, breakpoint) ?? 'auto') === 'auto' || breakpoint === 'phone',
        }"
      >
        <GridLayout
          :key="page.id"
          :widgets="page.widgets"
          :columns="page.columns"
          :rows="page.rows"
          :gap="page.gap"
          :default-columns="12"
          :container="page"
        />
      </main>
    </div>

    <nav v-if="nav === 'bottom'" class="bottom-nav" :inert="covered">
      <a
        v-for="p in navPages"
        :key="p.id"
        class="nav"
        :class="{ active: p.id === page.id }"
        :style="p.color ? { '--c': String(tokenValue(p.color)) } : undefined"
        :href="`/d/${dashboard.id}/${p.id}`"
        @click.prevent="runtime.navigate(p.id)"
      >
        <DashIcon :name="p.icon" /><span>{{ p.title }}</span>
      </a>
      <button v-if="lockButton" type="button" class="nav" @click="screens.lock()">
        <DashIcon name="lock" /><span>Lock</span>
      </button>
      <button
        v-if="standbyButton"
        type="button"
        class="nav"
        @click="press(standbyButton, screens.openStandby)"
      >
        <DashIcon :name="text(standbyButton.icon, 'power')" /><span>{{
          text(standbyButton.title)
        }}</span>
      </button>
    </nav>

    <StandbyScreen
      v-if="dashboard.standby && standbyShown"
      :inert="lockShown || sequencer.visible.value || helpTopic !== undefined"
      :standby="dashboard.standby"
      :logo="logoUrl"
      :name="brandName"
      :room="brandRoom"
      :time="time"
      :date="date"
      :home="dashboard.home"
      :scope="pageScope"
      @press="(link) => press(link)"
    />
    <button
      v-if="waiting && !waitingInBar && helpTopic === undefined"
      type="button"
      class="notice waiting-for-you"
      @click="showWaiting"
    >
      <DashIcon name="user" /><span>Waiting for you: {{ waiting.step }}</span>
      <DashIcon name="right" />
    </button>
    <ChecklistOverlay
      v-if="sequence?.manual && sequencer.visible.value"
      :sequence="sequence"
      @confirm="(step) => sequencer.confirm(step)"
      @cancel="sequencer.cancel()"
      @open="sequencer.open()"
    />
    <SequenceOverlay
      v-else-if="sequence && sequencer.visible.value"
      :sequence="sequence"
      @cancel="sequencer.cancel()"
      @open="sequencer.open()"
    />
    <HelpOverlay
      v-if="help && helpTopic !== undefined"
      :help="help"
      :topic="helpTopic"
      @select="(id) => (helpTopic = id)"
      @close="helpTopic = undefined"
    />
    <div v-if="guideShown" class="screen guide-screen">
      <GuideOverlay
        :topic="guideShown.topic"
        :can-finish="!!guideShown.done"
        @done="finishGuide"
        @close="guideShown = undefined"
      />
    </div>
    <LockScreen
      v-if="lockShown"
      :lock="screens.lockScreen.value"
      :pin-length="preview ? 4 : (live.panelLock.pinLength ?? 0)"
      :relock-minutes="live.panelLock.locked ? live.panelLock.relockMinutes : undefined"
      :locked-at="screens.lockedAt.value"
      :logo="logoUrl"
      :name="brandName"
      :room="brandRoom"
      :time="time"
      :scope="pageScope"
      :runtime="runtime"
      @unlocked="screens.unlocked()"
    />

    <p v-if="pressFailure" class="notice failed" role="alert">
      {{ pressed ? `${pressed}: ` : '' }}{{ pressFailure }}
    </p>
    <p v-else-if="connectionNotice" class="notice" role="status">
      <span class="dot warn" />{{ connectionNotice }}
    </p>
    <p v-else-if="pressPending" class="notice" role="status">
      <span class="spin" />{{ pressed || 'Working' }}…
    </p>

    <div v-if="confirmRequest" class="confirm" role="dialog" aria-modal="true">
      <div class="card">
        <p>{{ confirmRequest.message }}</p>
        <div class="actions">
          <button type="button" class="btn" @click="answer(false)">Cancel</button>
          <button type="button" class="btn solid" @click="answer(true)">Yes</button>
        </div>
      </div>
    </div>
  </div>
  <div v-else class="grid min-h-full place-items-center text-ink-400">Loading…</div>
</template>

<style>
.dash .notice {
  position: fixed;
  left: 50%;
  top: 8px;
  transform: translateX(-50%);
  z-index: 9;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(560px, calc(100vw - 32px));
  margin: 0;
  padding: 12px 20px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--text) 18%, transparent);
  background: color-mix(in srgb, var(--bg) 95%, transparent);
  color: var(--text);
  font-size: 16px;
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.5);
  pointer-events: none;
  /* Most commands are confirmed at once: don't flash. */
  animation: dash-notice 0.2s 0.3s both;
}
/* This one can be tapped. */
.dash .notice.waiting-for-you {
  pointer-events: auto;
  animation: none;
  cursor: pointer;
  font: inherit;
  font-size: 17px;
  font-weight: 600;
  min-height: 56px;
  border-color: color-mix(in srgb, var(--warn) 55%, transparent);
}
.dash .waiting-for-you {
  color: var(--warn);
}
.dash .waiting-for-you span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dash .waiting-for-you svg.i {
  width: 20px;
  height: 20px;
  flex: none;
}
.dash .notice.failed {
  background: color-mix(in srgb, var(--danger) 90%, black);
  color: #fff;
  animation: none;
}
@keyframes dash-notice {
  from {
    opacity: 0;
  }
}
.dash .confirm {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.5);
  z-index: 10;
}
.dash .confirm .card {
  width: min(420px, calc(100vw - 32px));
  display: flex;
  flex-direction: column;
  gap: 20px;
  font-size: 18px;
}
.dash .confirm p {
  margin: 0;
}
.dash .confirm .actions {
  display: flex;
  gap: 12px;
}
.dash .confirm .actions .btn {
  flex: 1;
}
</style>
