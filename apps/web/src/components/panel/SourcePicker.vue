<script setup lang="ts">
import type { EntityId } from '@enlighten/core';
/**
 * A grid of large buttons bound to a `source-select` capability. The confirmed source is lit
 * in the bus colour; a requested one pulses amber until the device confirms it.
 */
import { computed } from 'vue';
import { sendCommand } from '../../lib/live.ts';
import { useEntity } from '../../lib/useEntity.ts';

const props = withDefaults(
  defineProps<{ entityId: string | undefined; label?: string; tone?: 'live' | 'cue' | 'accent' }>(),
  { tone: 'live' },
);

const source = useEntity(() => props.entityId, 'source-select');
const options = computed(() => source.state.value?.options ?? []);
const selected = computed(() => source.state.value?.selected ?? null);
const requested = computed(() => source.pending.value?.target as string | undefined);

const toneClass = {
  live: 'bg-live text-white shadow-live/50',
  cue: 'bg-cue text-ink-950 shadow-cue/50',
  accent: 'bg-accent text-ink-950 shadow-accent/50',
};

function choose(option: string) {
  if (!props.entityId || !source.available.value || option === selected.value) return;
  sendCommand(
    {
      entityId: props.entityId as EntityId,
      capability: 'source-select',
      action: 'select',
      params: { option },
    },
    {
      target: option,
      confirmedBy: (state) => (state as { selected: string | null }).selected === option,
    },
  );
}
</script>

<template>
  <section class="flex flex-col gap-3">
    <header class="flex items-baseline justify-between">
      <h3 class="text-sm font-semibold uppercase tracking-wider text-ink-300">
        {{ label ?? source.name.value ?? 'Source' }}
      </h3>
      <span v-if="!source.available.value" class="text-xs text-ink-400">{{
        source.reason.value
      }}</span>
      <span v-else-if="source.failure.value" class="text-xs text-live" role="alert">
        {{ source.failure.value.message }}
      </span>
    </header>
    <div
      class="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2"
      :class="{ offline: !source.available.value }"
    >
      <button
        v-for="option in options"
        :key="option.id"
        type="button"
        class="flex h-16 items-center justify-center rounded-xl px-3 text-center text-base font-semibold leading-tight transition-colors active:scale-[0.98]"
        :class="[
          option.id === selected
            ? [toneClass[tone], 'shadow-[0_0_24px_-6px]']
            : 'bg-ink-800 text-ink-100 hover:bg-ink-700',
          { 'pending-ring': requested === option.id },
        ]"
        :aria-pressed="option.id === selected"
        :disabled="!source.available.value"
        @click="choose(option.id)"
      >
        {{ option.label }}
      </button>
      <p v-if="options.length === 0" class="col-span-full text-sm text-ink-400">No sources yet</p>
    </div>
  </section>
</template>
