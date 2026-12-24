<script setup lang="ts">
/**
 * The building overview: every room as a card with its devices' health, what is on, what is
 * running, its checklists, the service lock and its quick actions. Tapping a room opens its
 * page (`/overview/<room>`): its devices and entities zone by zone. Panels and people may open
 * it; any room may be controlled from it, as from any dashboard.
 *
 * Its structure comes from `/api/overview`; live state comes over the WebSocket.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { EntitySnapshot, Overview, OverviewRoom } from '@enlighten/core';
import { api } from '../lib/api.ts';
import { failureFor, live, pendingFor, sendCommand, subscribe } from '../lib/live.ts';
import {
  healthCounts,
  healthOf,
  onNow,
  pressOf,
  running,
  stateText,
  type Health,
} from '../overview/summary.ts';

const route = useRoute();
const router = useRouter();

const overview = ref<Overview>();
const error = ref<string>();

async function load() {
  try {
    overview.value = await api.overview();
    error.value = undefined;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(load);
// Rooms, names or devices changed, or config did (scripts' rooms, the lock's rules).
watch(() => [live.labelsVersion, live.dashboardsVersion], load);
watch(
  () => [...live.devices.keys()].sort().join(),
  () => void load(),
);

watch(overview, (o) => {
  if (!o) return;
  subscribe([
    o.lockEntityId,
    ...o.rooms.flatMap((r) => [
      ...r.entities,
      ...r.routines,
      ...r.checklists,
      ...r.quickActions.map((a) => a.entityId),
    ]),
  ]);
});

const entities = computed(() => live.entities as ReadonlyMap<string, EntitySnapshot>);
const snapshot = (id: string) => entities.value.get(id);

/** The room whose page is open, by the address; undefined on the overview itself. */
const roomParam = computed(() =>
  typeof route.params.room === 'string' && route.params.room ? route.params.room : undefined,
);
const open = computed(() =>
  roomParam.value === undefined
    ? undefined
    : overview.value?.rooms.find((r) => (r.id ?? 'elsewhere') === roomParam.value),
);

const back = computed(() =>
  typeof route.query.back === 'string' && route.query.back.startsWith('/') ? route.query.back : '/',
);
function goBack() {
  if (roomParam.value !== undefined) {
    void router.push({ path: '/overview', query: route.query });
  } else void router.push(back.value);
}
function openRoom(room: OverviewRoom) {
  void router.push({ path: `/overview/${room.id ?? 'elsewhere'}`, query: route.query });
}

const lockOn = computed(() => snapshot(overview.value?.lockEntityId ?? '')?.state.switch?.on);
// Which rooms the lock holds is worked out by the server, so ask again when it turns on or off.
watch(lockOn, (now, before) => {
  if (before !== undefined && now !== before) void load();
});

// --- quick actions ----------------------------------------------------------------------------

function press(entityId: string) {
  const target = snapshot(entityId);
  const how = pressOf(target);
  if (!how) return;
  sendCommand({ entityId, capability: how.capability, action: how.action, params: {} } as never);
}
const busy = (entityId: string) => {
  const how = pressOf(snapshot(entityId));
  return (
    (how && pendingFor(entityId, how.capability) !== undefined) ||
    snapshot(entityId)?.state.run?.state === 'running'
  );
};
const failed = (entityId: string) => {
  const how = pressOf(snapshot(entityId));
  return how ? failureFor(entityId, how.capability)?.message : undefined;
};

// --- a room's page ----------------------------------------------------------------------------

/** The open room's entities, zone by zone (its devices' zones), each by device. */
const sections = computed(() => {
  const room = open.value;
  if (!room) return [];
  const zoneOfDevice = new Map(room.devices.map((d) => [d.id, d.zone]));
  const labelOf = new Map(room.devices.map((d) => [d.id, d.label]));
  const groups = [
    ...room.zones.map((z) => ({ id: z.id as string | undefined, title: z.name })),
    { id: undefined, title: room.zones.length ? 'Elsewhere in the room' : '' },
  ].map((zone) => {
    const inZone = room.entities
      .map((id) => snapshot(id))
      .filter((s): s is EntitySnapshot => s !== undefined)
      .filter(
        (s) => (s.definition.zone?.id ?? zoneOfDevice.get(s.definition.deviceId)) === zone.id,
      );
    const devices = new Map<string, EntitySnapshot[]>();
    for (const s of inZone) {
      const list = devices.get(s.definition.deviceId) ?? [];
      list.push(s);
      devices.set(s.definition.deviceId, list);
    }
    return {
      ...zone,
      devices: [...devices].map(([id, list]) => ({
        id,
        label: labelOf.get(id) ?? id,
        entities: list.sort((a, b) => a.definition.name.localeCompare(b.definition.name)),
      })),
    };
  });
  return groups.filter((g) => g.devices.length > 0);
});

const deviceHealth = (room: OverviewRoom, id: string): Health => {
  const device = room.devices.find((d) => d.id === id);
  return healthOf(live.devices.get(id)?.status ?? device?.status ?? 'connecting');
};

const HEALTH: Record<Health, { label: string; dot: string }> = {
  online: { label: 'Online', dot: 'bg-cue' },
  warning: { label: 'Warning', dot: 'bg-pending' },
  offline: { label: 'Offline', dot: 'bg-live' },
  disabled: { label: 'Disabled', dot: 'bg-ink-500' },
};

const LOCK = {
  off: { text: 'Unlocked', tone: 'bg-ink-700 text-ink-300' },
  held: { text: 'Service lock on', tone: 'bg-live/15 text-live' },
  free: { text: 'Lock on elsewhere', tone: 'bg-pending/15 text-pending' },
} as const;
/** The lock as the card shows it; the server works out which rooms it holds. */
const lockOf = (room: OverviewRoom) => room.lock;

const MAX_ON = 6;
</script>

<template>
  <div class="ov flex h-full flex-col">
    <header class="flex shrink-0 items-center gap-3 border-b border-ink-800 px-4 py-3">
      <button
        type="button"
        class="flex h-12 min-w-12 items-center justify-center rounded-xl bg-ink-800 px-4 font-semibold hover:bg-ink-700"
        @click="goBack"
      >
        ‹ {{ roomParam !== undefined ? 'All rooms' : 'Back' }}
      </button>
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-xl font-semibold">
          {{ open ? open.name : 'Building overview' }}
        </h1>
        <p class="truncate text-sm text-ink-400">
          {{ overview?.site.name }}
          <template v-if="!open && overview">
            · {{ overview.rooms.length }} {{ overview.rooms.length === 1 ? 'room' : 'rooms' }}
          </template>
        </p>
      </div>
      <span
        v-if="lockOn !== undefined"
        class="rounded-full px-3 py-1.5 text-sm font-semibold"
        :class="lockOn ? 'bg-live/15 text-live' : 'bg-ink-800 text-ink-300'"
      >
        {{ lockOn ? 'Service lock on' : 'Service lock off' }}
      </span>
    </header>

    <p v-if="error" class="p-6 text-live">{{ error }}</p>

    <!-- Every room -->
    <main
      v-else-if="overview && roomParam === undefined"
      class="min-h-0 flex-1 overflow-y-auto p-4"
    >
      <div class="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,22rem),1fr))]">
        <article
          v-for="room in overview.rooms"
          :key="room.id ?? ''"
          class="flex flex-col gap-3 rounded-2xl border border-ink-700 bg-ink-850 p-4"
        >
          <button
            type="button"
            class="-m-2 flex items-start gap-3 rounded-xl p-2 text-left hover:bg-ink-800"
            :aria-label="`Open ${room.name}`"
            @click="openRoom(room)"
          >
            <span class="min-w-0 flex-1">
              <span class="block truncate text-lg font-semibold">{{ room.name }}</span>
              <span class="block truncate text-sm text-ink-400">
                {{ room.devices.length }} {{ room.devices.length === 1 ? 'device' : 'devices' }}
                <template v-if="room.zones.length">
                  · {{ room.zones.map((z) => z.name).join(', ') }}
                </template>
                <template v-if="room.panels">
                  · {{ room.panels }} {{ room.panels === 1 ? 'panel' : 'panels' }}
                </template>
              </span>
            </span>
            <span class="text-2xl leading-none text-ink-400" aria-hidden="true">›</span>
          </button>

          <!-- Health -->
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <template v-for="(count, kind) in healthCounts(room, live.devices)" :key="kind">
              <span v-if="count > 0 || kind === 'online'" class="flex items-center gap-1.5">
                <span class="h-2.5 w-2.5 rounded-full" :class="HEALTH[kind].dot" />
                {{ count }} {{ HEALTH[kind].label.toLowerCase() }}
              </span>
            </template>
            <span
              class="ml-auto rounded-full px-2.5 py-1 text-xs font-semibold"
              :class="LOCK[lockOf(room)].tone"
            >
              {{ LOCK[lockOf(room)].text }}
            </span>
          </div>

          <!-- On now -->
          <div>
            <h3 class="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-400">On now</h3>
            <p v-if="onNow(room, entities).length === 0" class="text-sm text-ink-400">
              Nothing is on.
            </p>
            <ul v-else class="flex flex-wrap gap-1.5">
              <li
                v-for="s in onNow(room, entities).slice(0, MAX_ON)"
                :key="s.definition.id"
                class="rounded-lg bg-cue/15 px-2 py-1 text-sm text-cue"
              >
                {{ s.definition.name }}
              </li>
              <li
                v-if="onNow(room, entities).length > MAX_ON"
                class="rounded-lg bg-ink-800 px-2 py-1 text-sm text-ink-300"
              >
                and {{ onNow(room, entities).length - MAX_ON }} more
              </li>
            </ul>
          </div>

          <!-- Running -->
          <div v-if="running(room, entities).length">
            <h3 class="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-400">Running</h3>
            <ul class="flex flex-col gap-1 text-sm">
              <li
                v-for="s in running(room, entities)"
                :key="s.definition.id"
                class="flex items-center gap-2"
              >
                <span class="h-2 w-2 animate-pulse rounded-full bg-pending" />
                {{ s.definition.name }}
              </li>
            </ul>
          </div>

          <!-- Checklists -->
          <div v-for="id in room.checklists" :key="id">
            <template v-if="snapshot(id)?.state.checklist">
              <div class="mb-1 flex items-baseline justify-between gap-2 text-sm">
                <span class="truncate">{{ snapshot(id)!.definition.name }}</span>
                <span class="shrink-0 text-ink-400">
                  {{ snapshot(id)!.state.checklist!.done }} of
                  {{ snapshot(id)!.state.checklist!.total }}
                </span>
              </div>
              <div class="h-2 overflow-hidden rounded-full bg-ink-800">
                <div
                  class="h-full rounded-full"
                  :class="snapshot(id)!.state.checklist!.complete ? 'bg-cue' : 'bg-accent'"
                  :style="{
                    width: `${
                      (100 * snapshot(id)!.state.checklist!.done) /
                      Math.max(1, snapshot(id)!.state.checklist!.total)
                    }%`,
                  }"
                />
              </div>
            </template>
          </div>

          <!-- Quick actions -->
          <div v-if="room.quickActions.length" class="mt-auto flex flex-wrap gap-2 pt-1">
            <button
              v-for="a in room.quickActions"
              :key="a.entityId"
              type="button"
              class="h-12 min-w-24 flex-1 rounded-xl bg-ink-700 px-4 font-semibold hover:bg-ink-600 disabled:opacity-60"
              :class="busy(a.entityId) ? 'pending-ring' : ''"
              :disabled="
                !pressOf(snapshot(a.entityId)) ||
                snapshot(a.entityId)?.availability.online === false
              "
              :title="failed(a.entityId)"
              @click="press(a.entityId)"
            >
              {{ snapshot(a.entityId)?.definition.name ?? a.name }}
            </button>
          </div>
        </article>
      </div>
      <p v-if="overview.rooms.length === 0" class="p-6 text-center text-ink-400">
        Nothing to show yet.
      </p>
    </main>

    <!-- One room -->
    <main v-else-if="overview" class="min-h-0 flex-1 overflow-y-auto p-4">
      <p v-if="!open" class="p-6 text-center text-ink-400">This room isn’t there any more.</p>
      <template v-else>
        <div v-if="open.quickActions.length" class="mb-4 flex flex-wrap gap-2">
          <button
            v-for="a in open.quickActions"
            :key="a.entityId"
            type="button"
            class="h-12 rounded-xl bg-ink-700 px-5 font-semibold hover:bg-ink-600 disabled:opacity-60"
            :class="busy(a.entityId) ? 'pending-ring' : ''"
            :disabled="!pressOf(snapshot(a.entityId))"
            :title="failed(a.entityId)"
            @click="press(a.entityId)"
          >
            {{ snapshot(a.entityId)?.definition.name ?? a.name }}
          </button>
        </div>
        <p v-if="sections.length === 0" class="p-6 text-center text-ink-400">
          Nothing in this room yet. Put devices in it under Admin › Devices.
        </p>
        <section v-for="section in sections" :key="section.id ?? ''" class="mb-6">
          <h2
            v-if="section.title"
            class="mb-2 text-sm font-semibold uppercase tracking-wide text-ink-400"
          >
            {{ section.title }}
          </h2>
          <div
            class="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr))]"
          >
            <article
              v-for="device in section.devices"
              :key="device.id"
              class="rounded-2xl border border-ink-700 bg-ink-850"
            >
              <header class="flex items-center gap-2 border-b border-ink-700 px-4 py-3">
                <span
                  class="h-2.5 w-2.5 rounded-full"
                  :class="HEALTH[deviceHealth(open, device.id)].dot"
                  :title="HEALTH[deviceHealth(open, device.id)].label"
                />
                <span class="min-w-0 flex-1 truncate font-semibold">{{ device.label }}</span>
                <span class="text-sm text-ink-400">
                  {{ HEALTH[deviceHealth(open, device.id)].label }}
                </span>
              </header>
              <ul class="divide-y divide-ink-800">
                <li
                  v-for="s in device.entities"
                  :key="s.definition.id"
                  class="flex min-h-12 items-center gap-3 px-4 py-2 text-sm"
                >
                  <span class="min-w-0 flex-1 truncate">{{ s.definition.name }}</span>
                  <span
                    class="shrink-0"
                    :class="
                      !s.availability.online
                        ? 'text-ink-500'
                        : stateText(s) === 'On'
                          ? 'text-cue'
                          : 'text-ink-300'
                    "
                  >
                    {{ stateText(s) }}
                  </span>
                  <button
                    v-if="s.definition.capabilities.power || s.definition.capabilities.switch"
                    type="button"
                    class="h-10 shrink-0 rounded-lg bg-ink-700 px-3 font-semibold hover:bg-ink-600 disabled:opacity-50"
                    :disabled="!s.availability.online"
                    :aria-label="`Turn ${s.definition.name} on or off`"
                    @click="press(s.definition.id)"
                  >
                    {{ stateText(s) === 'On' ? 'Turn off' : 'Turn on' }}
                  </button>
                </li>
              </ul>
            </article>
          </div>
        </section>
      </template>
    </main>
  </div>
</template>
