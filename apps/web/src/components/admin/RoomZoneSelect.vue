<script setup lang="ts">
/**
 * A room, or a zone of one, picked from a list grouped by room: each room, then its zones.
 * Emits `{ room, zone }` with null for what is cleared; choosing a zone gives its room too.
 * `rooms-only` leaves the zones out (a panel's home room).
 */
import { computed } from 'vue';
import type { RoomInfo } from '@enlighten/core';

const props = defineProps<{
  rooms: readonly RoomInfo[];
  room?: string | undefined;
  zone?: string | undefined;
  /** The text for "nothing set", e.g. "No room" or "As its device (Booth)". */
  none?: string;
  roomsOnly?: boolean;
  label?: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{ change: [value: { room: string | null; zone: string | null }] }>();

const value = computed(() =>
  props.zone && !props.roomsOnly ? `zone:${props.zone}` : props.room ? `room:${props.room}` : '',
);

function onChange(event: Event) {
  const picked = (event.target as HTMLSelectElement).value;
  if (picked.startsWith('zone:')) {
    const id = picked.slice(5);
    const room = props.rooms.find((r) => r.zones.some((z) => z.id === id));
    emit('change', { room: room?.id ?? null, zone: id });
  } else if (picked.startsWith('room:')) {
    emit('change', { room: picked.slice(5), zone: null });
  } else emit('change', { room: null, zone: null });
}
</script>

<template>
  <select
    :value="value"
    :aria-label="label"
    :disabled="disabled"
    class="h-11 rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent disabled:opacity-60"
    @change="onChange"
  >
    <option value="">{{ none ?? 'No room' }}</option>
    <template v-if="roomsOnly">
      <option v-for="r in rooms" :key="r.id" :value="`room:${r.id}`">{{ r.name }}</option>
    </template>
    <template v-else>
      <optgroup v-for="r in rooms" :key="r.id" :label="r.name">
        <option :value="`room:${r.id}`">{{ r.name }}</option>
        <option v-for="z in r.zones" :key="z.id" :value="`zone:${z.id}`">
          {{ r.name }} › {{ z.name }}
        </option>
      </optgroup>
    </template>
    <!-- A room or zone that is gone still shows, rather than "No room". -->
    <option v-if="value && !rooms.length" :value="value" disabled>
      {{ value.slice(5) }}
    </option>
  </select>
</template>
