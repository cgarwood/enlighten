<script setup lang="ts">
/**
 * A room at a glance: its devices' health, what is on, what is running, the checklists being
 * worked through, whether its panels are locked and its quick actions. A line each, so the card stays small
 * however much the room has; the room's page has the rest. The slot is for more, above the quick
 * actions.
 */
import { computed } from 'vue';
import type { EntitySnapshot, OverviewRoom } from '@enlighten/core';
import { live } from '../lib/live.ts';
import { HEALTH, lockedText } from './labels.ts';
import { busy, failed, press } from './press.ts';
import { healthCounts, onNow, pressOf, running, underway } from './summary.ts';

const props = defineProps<{ room: OverviewRoom }>();
const emit = defineEmits<{ open: [] }>();

const entities = computed(() => live.entities as ReadonlyMap<string, EntitySnapshot>);
const snapshot = (id: string) => entities.value.get(id);
const names = (list: EntitySnapshot[]) => list.map((s) => s.definition.name).join(', ');

const health = computed(() =>
  Object.entries(healthCounts(props.room, live.devices))
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => ({ count, ...HEALTH[kind as keyof typeof HEALTH] })),
);
const lines = computed(() => {
  const on = onNow(props.room, entities.value);
  const busyNow = running(props.room, entities.value);
  const lists = underway(props.room, entities.value);
  return [
    {
      label: 'On',
      count: on.length,
      text: on.length ? names(on) : 'Nothing',
      tone: on.length ? 'text-cue' : 'text-ink-400',
    },
    ...(busyNow.length
      ? [{ label: 'Running', count: busyNow.length, text: names(busyNow), tone: 'text-pending' }]
      : []),
    ...(lists.length
      ? [
          {
            label: lists.length === 1 ? 'Checklist' : 'Checklists',
            count: lists.length,
            text: lists
              .map((s) => {
                const { done, total } = s.state.checklist!;
                return `${s.definition.name}, ${done} of ${total}`;
              })
              .join(' · '),
            tone: 'text-accent',
          },
        ]
      : []),
  ];
});

const MAX_ACTIONS = 4;
/** With more than fit, the last place is for the way to the others. */
const actions = computed(() => {
  const all = props.room.quickActions;
  return all.length > MAX_ACTIONS ? all.slice(0, MAX_ACTIONS - 1) : all;
});
</script>

<template>
  <article class="flex flex-col gap-3 rounded-2xl border border-ink-700 bg-ink-850 p-4">
    <button
      type="button"
      class="-m-2 flex flex-col gap-3 rounded-xl p-2 text-left transition hover:bg-ink-800"
      :aria-label="`Open ${room.name}`"
      :aria-describedby="`room-${room.id ?? 'elsewhere'}`"
      @click="emit('open')"
    >
      <span class="flex w-full items-center gap-3">
        <span class="min-w-0 flex-1 truncate text-lg font-semibold">{{ room.name }}</span>
        <span
          v-if="room.lockedPanels"
          class="shrink-0 rounded-full bg-live/15 px-2.5 py-1 text-xs font-semibold text-live"
        >
          {{ lockedText(room.lockedPanels, room.panels) }}
        </span>
        <span class="text-2xl leading-none text-ink-400" aria-hidden="true">›</span>
      </span>

      <span :id="`room-${room.id ?? 'elsewhere'}`" class="flex w-full flex-col gap-3">
        <span class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span v-for="h in health" :key="h.label" class="flex items-center gap-1.5">
            <span class="h-2.5 w-2.5 rounded-full" :class="h.dot" />
            {{ h.count }} {{ h.label.toLowerCase() }}
          </span>
          <span v-if="health.length === 0" class="text-ink-400">No devices</span>
        </span>

        <span class="flex w-full flex-col gap-1.5 text-sm">
          <span v-for="line in lines" :key="line.label" class="flex w-full items-baseline gap-2">
            <span class="w-20 shrink-0 text-ink-400">{{ line.label }}</span>
            <span v-if="line.count > 1" class="shrink-0 font-semibold" :class="line.tone">
              {{ line.count }}
            </span>
            <span class="min-w-0 flex-1 truncate" :class="line.count > 1 ? '' : line.tone">
              {{ line.text }}
            </span>
          </span>
        </span>
      </span>
    </button>

    <div v-if="$slots.default || actions.length" class="mt-auto flex flex-col gap-2 pt-1">
      <slot />
      <div v-if="actions.length" class="grid grid-cols-2 gap-2">
        <button
          v-for="a in actions"
          :key="a.entityId"
          type="button"
          class="h-12 min-w-0 truncate rounded-xl bg-ink-700 px-3 font-semibold only:col-span-2 hover:bg-ink-600 disabled:opacity-60"
          :class="busy(a.entityId) ? 'pending-ring' : ''"
          :disabled="
            !pressOf(snapshot(a.entityId)) || snapshot(a.entityId)?.availability.online === false
          "
          :title="failed(a.entityId)"
          @click="press(a.entityId)"
        >
          {{ snapshot(a.entityId)?.definition.name ?? a.name }}
        </button>
        <button
          v-if="actions.length < room.quickActions.length"
          type="button"
          class="h-12 rounded-xl border border-ink-600 px-3 text-ink-300 hover:bg-ink-800"
          :aria-label="`More actions in ${room.name}`"
          @click="emit('open')"
        >
          {{ room.quickActions.length - actions.length }} more
        </button>
      </div>
    </div>
  </article>
</template>
