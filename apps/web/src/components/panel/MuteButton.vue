<script setup lang="ts">
import type { EntityId } from '@enlighten/core';
import { computed } from 'vue';
import { sendCommand } from '../../lib/live.ts';
import { useEntity } from '../../lib/useEntity.ts';

const props = defineProps<{ entityId: string | undefined }>();
const mute = useEntity(() => props.entityId, 'mute');

/** Shows the requested state while waiting, then the confirmed one. */
const muted = computed(() => {
  const target = mute.pending.value?.target;
  return typeof target === 'boolean' ? target : (mute.state.value?.muted ?? false);
});

function toggle() {
  if (!props.entityId || !mute.available.value) return;
  const next = !muted.value;
  // Send an explicit value rather than "toggle", so a double tap can't undo itself.
  sendCommand(
    {
      entityId: props.entityId as EntityId,
      capability: 'mute',
      action: 'set',
      params: { muted: next },
    },
    { target: next, confirmedBy: (state) => (state as { muted: boolean }).muted === next },
  );
}
</script>

<template>
  <button
    type="button"
    class="h-16 w-full rounded-xl text-lg font-semibold tracking-wide transition-colors active:scale-[0.98]"
    :class="[
      muted
        ? 'bg-live text-white shadow-[0_0_24px_-4px] shadow-live/60'
        : 'bg-ink-800 text-ink-300',
      { 'pending-ring': mute.pending.value, offline: !mute.available.value },
    ]"
    :aria-pressed="muted"
    :disabled="!mute.available.value"
    @click="toggle"
  >
    {{ muted ? 'MUTED' : 'MUTE' }}
  </button>
</template>
