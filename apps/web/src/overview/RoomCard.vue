<script setup lang="ts">
/**
 * A room at a glance: its devices' health, what is on, what is running, its checklists, the
 * service lock and its quick actions. The slot is for more, above the quick actions.
 */
import { computed } from 'vue';
import type { EntitySnapshot, OverviewRoom } from '@enlighten/core';
import { live } from '../lib/live.ts';
import { HEALTH, LOCK } from './labels.ts';
import { busy, failed, press } from './press.ts';
import { healthCounts, onNow, pressOf, running } from './summary.ts';

defineProps<{ room: OverviewRoom }>();
const emit = defineEmits<{ open: [] }>();

const entities = computed(() => live.entities as ReadonlyMap<string, EntitySnapshot>);
const snapshot = (id: string) => entities.value.get(id);

const MAX_ON = 6;
</script>

<template>
  <article class="flex flex-col gap-3 rounded-2xl border border-ink-700 bg-ink-850 p-4">
    <button
      type="button"
      class="-m-2 flex items-start gap-3 rounded-xl p-2 text-left hover:bg-ink-800"
      :aria-label="`Open ${room.name}`"
      @click="emit('open')"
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
        :class="LOCK[room.lock].tone"
      >
        {{ LOCK[room.lock].text }}
      </span>
    </div>

    <!-- On now -->
    <div>
      <h3 class="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-400">On now</h3>
      <p v-if="onNow(room, entities).length === 0" class="text-sm text-ink-400">Nothing is on.</p>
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

    <slot />

    <!-- Quick actions -->
    <div v-if="room.quickActions.length" class="mt-auto flex flex-wrap gap-2 pt-1">
      <button
        v-for="a in room.quickActions"
        :key="a.entityId"
        type="button"
        class="h-12 min-w-24 flex-1 rounded-xl bg-ink-700 px-4 font-semibold hover:bg-ink-600 disabled:opacity-60"
        :class="busy(a.entityId) ? 'pending-ring' : ''"
        :disabled="
          !pressOf(snapshot(a.entityId)) || snapshot(a.entityId)?.availability.online === false
        "
        :title="failed(a.entityId)"
        @click="press(a.entityId)"
      >
        {{ snapshot(a.entityId)?.definition.name ?? a.name }}
      </button>
    </div>
  </article>
</template>
