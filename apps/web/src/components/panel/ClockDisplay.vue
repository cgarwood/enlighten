<script setup lang="ts">
import type { EntityId } from '@enlighten/core';
/**
 * Shows a `clock` capability. The display is computed every frame from the clock's reference
 * point and the server's time, so it runs smoothly with no traffic while the clock runs.
 */
import { clockValueAt } from '@enlighten/core';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { sendCommand, serverNow } from '../../lib/live.ts';
import { useEntity } from '../../lib/useEntity.ts';

const props = defineProps<{ entityId: string | undefined; label?: string }>();
const clock = useEntity(() => props.entityId, 'clock');
const now = ref(serverNow());
let frame = 0;

const tick = () => {
  now.value = serverNow();
  frame = requestAnimationFrame(tick);
};
onMounted(() => (frame = requestAnimationFrame(tick)));
onBeforeUnmount(() => cancelAnimationFrame(frame));

const value = computed(() => (clock.state.value ? clockValueAt(clock.state.value, now.value) : 0));
const running = computed(() => clock.state.value?.rate !== 0 && clock.state.value !== undefined);
const overrun = computed(() => clock.state.value?.kind === 'countdown' && value.value < 0);

const display = computed(() => {
  const ms = Math.abs(value.value);
  // Count down in whole seconds the way a stage timer does: 4:59.2 shows as 5:00.
  const total =
    clock.state.value?.kind === 'countdown' && value.value > 0
      ? Math.ceil(ms / 1000)
      : Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${overrun.value ? '+' : ''}${h > 0 ? `${h}:${pad(m)}` : m}:${pad(s)}`;
});

const controllable = computed(() => {
  const id = props.entityId;
  return id !== undefined && clock.available.value;
});

function act(action: 'start' | 'stop' | 'reset') {
  if (!props.entityId || !controllable.value) return;
  const before = clock.state.value;
  sendCommand(
    { entityId: props.entityId as EntityId, capability: 'clock', action, params: {} },
    // Any new reference point from the device confirms it.
    { confirmedBy: (state) => state !== before },
  );
}
</script>

<template>
  <section class="flex flex-col gap-3 rounded-2xl border border-ink-700/60 bg-ink-850 p-4">
    <header class="flex items-baseline justify-between">
      <h3 class="text-sm font-semibold uppercase tracking-wider text-ink-300">
        {{ label ?? clock.name.value ?? 'Clock' }}
      </h3>
      <span v-if="!clock.available.value" class="text-xs text-ink-400">{{
        clock.reason.value
      }}</span>
    </header>
    <div
      class="text-center font-mono text-6xl font-semibold tabular-nums"
      :class="[
        overrun ? 'text-live' : running ? 'text-ink-100' : 'text-ink-300',
        { offline: !clock.available.value },
      ]"
    >
      {{ display }}
    </div>
    <div class="grid grid-cols-3 gap-2" :class="{ offline: !controllable }">
      <button
        type="button"
        class="h-14 rounded-xl font-semibold"
        :class="[
          running ? 'bg-ink-800 text-ink-300' : 'bg-cue text-ink-950',
          { 'pending-ring': clock.pending.value },
        ]"
        :disabled="!controllable"
        @click="act(running ? 'stop' : 'start')"
      >
        {{ running ? 'Stop' : 'Start' }}
      </button>
      <button
        type="button"
        class="col-span-2 h-14 rounded-xl bg-ink-800 font-semibold text-ink-100"
        :disabled="!controllable"
        @click="act('reset')"
      >
        Reset
      </button>
    </div>
  </section>
</template>
