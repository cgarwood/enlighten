<script setup lang="ts">
/** A room picked from a list. Emits its id, or null for none. */
import type { RoomInfo } from '@enlighten/core';

defineProps<{
  rooms: readonly RoomInfo[];
  room?: string | undefined;
  /** The text for "nothing set", e.g. "No room" or "As its device (Kids room)". */
  none?: string;
  label?: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{ change: [room: string | null] }>();
</script>

<template>
  <select
    :value="room ?? ''"
    :aria-label="label"
    :disabled="disabled"
    class="h-11 rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent disabled:opacity-60"
    @change="emit('change', ($event.target as HTMLSelectElement).value || null)"
  >
    <option value="">{{ none ?? 'No room' }}</option>
    <option v-for="r in rooms" :key="r.id" :value="r.id">{{ r.name }}</option>
    <!-- Until the rooms load, its id shows rather than "No room". -->
    <option v-if="room && !rooms.length" :value="room" disabled>{{ room }}</option>
  </select>
</template>
