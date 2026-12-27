<script setup lang="ts">
/**
 * The building overview: every room as a card with its devices' health, what is on, what is
 * running, its checklists, the service lock and its quick actions. Tapping a room opens its
 * page (`/overview/<room>`): its devices and entities zone by zone. Panels and people may open
 * it; any room may be controlled from it, as from any dashboard.
 *
 * Its structure comes from `/api/overview`; live state comes over the WebSocket.
 */
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { EntitySnapshot, OverviewRoom } from '@enlighten/core';
import { live } from '../lib/live.ts';
import { HEALTH } from '../overview/labels.ts';
import { busy, failed, press } from '../overview/press.ts';
import RoomCard from '../overview/RoomCard.vue';
import { healthOf, pressOf, stateText, type Health } from '../overview/summary.ts';
import { useOverview } from '../overview/use-overview.ts';

const route = useRoute();
const router = useRouter();

const { overview, error, lockOn, snapshot } = useOverview();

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
  // A room opened from the admin home page goes back there.
  if (roomParam.value !== undefined && back.value !== '/admin') {
    void router.push({ path: '/overview', query: route.query });
  } else void router.push(back.value);
}
function openRoom(room: OverviewRoom) {
  void router.push({ path: `/overview/${room.id ?? 'elsewhere'}`, query: route.query });
}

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
  const now = live.devices.get(id) ?? device;
  return healthOf(now?.status ?? 'connecting', now?.condition);
};
</script>

<template>
  <div class="ov flex h-full flex-col">
    <header class="flex shrink-0 items-center gap-3 border-b border-ink-800 px-4 py-3">
      <button
        type="button"
        class="flex h-12 min-w-12 items-center justify-center rounded-xl bg-ink-800 px-4 font-semibold hover:bg-ink-700"
        @click="goBack"
      >
        ‹ {{ roomParam !== undefined && back !== '/admin' ? 'All rooms' : 'Back' }}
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
        <RoomCard
          v-for="room in overview.rooms"
          :key="room.id ?? ''"
          :room="room"
          @open="openRoom(room)"
        />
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
