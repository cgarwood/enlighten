<script setup lang="ts">
/** One mixer channel: label, fader with meter, mute, and any error from the device. */
import { computed } from 'vue';
import { useEntity } from '../../lib/useEntity.ts';
import LevelFader from './LevelFader.vue';
import MuteButton from './MuteButton.vue';

const props = defineProps<{ entityId: string | undefined; label: string; detail?: string }>();

const level = useEntity(() => props.entityId, 'level');
const mute = useEntity(() => props.entityId, 'mute');
const failure = computed(() => level.failure.value ?? mute.failure.value);
</script>

<template>
  <section
    class="relative flex h-full min-w-0 flex-col gap-3 rounded-2xl border border-ink-700/60 bg-ink-850 p-3"
  >
    <header class="text-center">
      <h3 class="truncate text-base font-semibold">{{ label }}</h3>
      <p class="truncate text-xs text-ink-400">{{ detail ?? '\u00a0' }}</p>
    </header>
    <div class="min-h-0 flex-1">
      <LevelFader :entity-id="entityId" meter />
    </div>
    <MuteButton :entity-id="entityId" />
    <p
      v-if="!level.available.value"
      class="absolute inset-x-2 top-14 rounded-md bg-ink-950/90 px-2 py-1 text-center text-xs text-ink-300"
    >
      {{ level.reason.value }}
    </p>
    <p
      v-else-if="failure"
      class="absolute inset-x-2 bottom-20 rounded-md bg-live/90 px-2 py-1 text-center text-xs text-white"
      role="alert"
    >
      {{ failure.message }}
    </p>
  </section>
</template>
