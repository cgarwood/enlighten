<script setup lang="ts">
/**
 * An admin's start page, the whole system at a glance: what needs attention, each room (as on
 * the building overview) with its dashboards, and the server itself.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import type { DiscoveryStatus, OverviewRoom, PanelInfo, SystemInfo } from '@enlighten/core';
import type { Issue } from '@enlighten/core/dashboard';
import { api, type DashboardSummary } from '../lib/api.ts';
import { useDevices } from '../lib/devices.ts';
import { live } from '../lib/live.ts';
import { attention, type Severity } from '../overview/attention.ts';
import RoomCard from '../overview/RoomCard.vue';
import { useOverview } from '../overview/use-overview.ts';

const router = useRouter();
const { overview, error, lockOn } = useOverview();
const { devices, statusOf } = useDevices();

const dashboards = ref<DashboardSummary[]>([]);
const dashboardIssues = ref<Issue[]>([]);
const automationIssues = ref<Issue[]>([]);
const discovery = ref<DiscoveryStatus>();
const moduleProblems = ref<string[]>([]);
const system = ref<SystemInfo>();
const panels = ref<PanelInfo[]>([]);
const pairings = ref(0);
/** Everything was asked for once, so "all is well" isn't said too early. */
const checked = ref(false);

/** Each part by itself: one that fails doesn't take the others with it. */
const quietly = (work: Promise<unknown>) => work.catch(() => undefined);

const loadConfig = () =>
  Promise.all([
    quietly(api.dashboards().then((d) => (dashboards.value = d))),
    quietly(api.dashboardIssues().then((r) => (dashboardIssues.value = r.issues))),
    quietly(api.automations().then((r) => (automationIssues.value = r.issues))),
    quietly(api.modules().then((r) => (moduleProblems.value = r.problems))),
  ]);
const loadDiscovery = () => quietly(api.discovery().then((d) => (discovery.value = d)));
/** What nothing tells of when it changes. */
const loadSystem = () =>
  Promise.all([
    quietly(api.system().then((s) => (system.value = s))),
    quietly(api.panels().then((p) => (panels.value = p))),
    quietly(api.pendingPairings().then((p) => (pairings.value = p.length))),
  ]);

const REFRESH_MS = 15_000;
let timer: number | undefined;
onMounted(async () => {
  timer = window.setInterval(() => {
    if (!document.hidden && live.connection === 'connected') void loadSystem();
  }, REFRESH_MS);
  await Promise.all([loadConfig(), loadDiscovery(), loadSystem()]);
  checked.value = true;
});
onBeforeUnmount(() => window.clearInterval(timer));
watch(() => [live.dashboardsVersion, live.labelsVersion], loadConfig);
watch(() => live.discoveryVersion, loadDiscovery);

const items = computed(() =>
  attention({
    devices: devices.value.map((d) => ({ id: d.id, label: d.label, ...statusOf(d) })),
    discovery: discovery.value,
    dashboardIssues: dashboardIssues.value,
    automationIssues: automationIssues.value,
    pairings: pairings.value,
    moduleProblems: moduleProblems.value,
    system: system.value,
  }),
);
const problems = computed(() => items.value.filter((i) => i.severity !== 'info').length);
const DOT: Record<Severity, string> = {
  error: 'bg-live',
  warning: 'bg-pending',
  info: 'bg-accent',
};

// ---------- Rooms ----------

function openRoom(room: OverviewRoom) {
  void router.push({ path: `/overview/${room.id ?? 'elsewhere'}`, query: { back: '/admin' } });
}
/** Dashboards for no room, or one that is gone, have no card to be on. */
const dashboardsOf = (room: OverviewRoom) =>
  dashboards.value.filter((d) => room.id !== null && d.room?.id === room.id);
const otherDashboards = computed(() => {
  const ids = new Set(overview.value?.rooms.map((r) => r.id));
  return dashboards.value.filter((d) => !d.room || !ids.has(d.room.id));
});

// ---------- Server ----------

function duration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days) return `${days} d ${hours % 24} h`;
  if (hours) return `${hours} h ${minutes % 60} min`;
  return minutes ? `${minutes} min` : 'Just started';
}
const gigabytes = (bytes: number) => {
  const n = bytes / 1024 ** 3;
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} GB`;
};
const facts = computed(() => {
  const s = system.value;
  if (!s) return [];
  const connected = panels.value.filter((p) => p.connected).length;
  return [
    { label: 'Running for', value: duration(s.uptime), note: `Version ${s.version}` },
    {
      label: 'Server time',
      value: new Date(s.now).toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
        timeZone: s.timeZone,
      }),
      note: s.timeZone.replaceAll('_', ' '),
    },
    {
      label: 'Panels connected',
      value: panels.value.length ? `${connected} of ${panels.value.length}` : 'None yet',
      note: panels.value.length ? 'Paired tablets and screens' : 'Pair a tablet under Panels',
    },
    {
      label: 'Memory free',
      value: gigabytes(s.memory.free),
      note: `of ${gigabytes(s.memory.total)} on ${s.hostname}`,
    },
    ...(s.disk
      ? [
          {
            label: 'Disk free',
            value: gigabytes(s.disk.free),
            note: `of ${gigabytes(s.disk.total)}`,
          },
        ]
      : []),
  ];
});

const chip =
  'rounded-lg border border-ink-600 px-3 py-2 text-sm transition hover:border-accent hover:bg-ink-800';
</script>

<template>
  <main class="mx-auto flex max-w-6xl flex-col gap-8 p-6">
    <header class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-2xl font-semibold">{{ overview?.site.name ?? 'Home' }}</h1>
        <p class="flex items-center gap-2 text-sm text-ink-300" role="status">
          <template v-if="checked">
            <span class="h-2.5 w-2.5 rounded-full" :class="problems ? 'bg-pending' : 'bg-cue'" />
            {{
              problems
                ? `${problems} ${problems === 1 ? 'thing needs' : 'things need'} attention`
                : 'Everything is working'
            }}
          </template>
          <template v-else>Checking…</template>
        </p>
      </div>
      <span
        v-if="lockOn"
        class="rounded-full bg-live/15 px-3 py-1.5 text-sm font-semibold text-live"
      >
        Service lock on
      </span>
    </header>

    <p v-if="error" class="text-live" role="alert">{{ error }}</p>

    <section v-if="items.length" class="flex flex-col gap-3" aria-labelledby="home-attention">
      <h2 id="home-attention" class="text-sm font-medium text-ink-300">
        {{ problems ? 'Needs attention' : 'New' }}
      </h2>
      <ul class="grid gap-3 md:grid-cols-2">
        <li v-for="item in items" :key="item.key">
          <RouterLink
            :to="item.to"
            class="flex h-full items-start gap-3 rounded-xl border bg-ink-850 px-4 py-3 transition hover:bg-ink-800"
            :class="item.severity === 'error' ? 'border-live/50' : 'border-ink-700'"
          >
            <span class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" :class="DOT[item.severity]" />
            <span class="min-w-0 flex-1">
              <span class="block font-semibold">{{ item.title }}</span>
              <span class="line-clamp-2 text-sm text-ink-400">{{ item.text }}</span>
            </span>
            <span class="text-xl leading-6 text-ink-400" aria-hidden="true">›</span>
          </RouterLink>
        </li>
      </ul>
    </section>

    <section v-if="overview" class="flex flex-col gap-3" aria-labelledby="home-rooms">
      <h2 id="home-rooms" class="text-sm font-medium text-ink-300">Rooms</h2>
      <div class="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,22rem),1fr))]">
        <RoomCard
          v-for="room in overview.rooms"
          :key="room.id ?? ''"
          :room="room"
          @open="openRoom(room)"
        >
          <div v-if="dashboardsOf(room).length">
            <h3 class="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-400">
              Dashboards
            </h3>
            <div class="flex flex-wrap gap-2">
              <RouterLink
                v-for="d in dashboardsOf(room)"
                :key="d.id"
                :to="`/d/${d.id}`"
                :class="chip"
              >
                {{ d.title }}
              </RouterLink>
            </div>
          </div>
        </RoomCard>
      </div>
      <div v-if="otherDashboards.length" class="mt-2 flex flex-wrap items-center gap-2">
        <span class="mr-1 text-sm text-ink-400">Dashboards for no room:</span>
        <RouterLink v-for="d in otherDashboards" :key="d.id" :to="`/d/${d.id}`" :class="chip">
          {{ d.title }}
        </RouterLink>
      </div>
    </section>

    <section v-if="facts.length" class="flex flex-col gap-3" aria-labelledby="home-server">
      <h2 id="home-server" class="text-sm font-medium text-ink-300">Server</h2>
      <dl
        class="grid gap-x-6 gap-y-4 rounded-2xl border border-ink-700 bg-ink-850 p-4 [grid-template-columns:repeat(auto-fit,minmax(9.5rem,1fr))]"
      >
        <div v-for="f in facts" :key="f.label" class="min-w-0">
          <dt class="text-sm text-ink-400">{{ f.label }}</dt>
          <dd class="mt-0.5 text-lg font-semibold">{{ f.value }}</dd>
          <dd class="truncate text-sm text-ink-400" :title="f.note">{{ f.note }}</dd>
        </div>
      </dl>
    </section>
  </main>
</template>
