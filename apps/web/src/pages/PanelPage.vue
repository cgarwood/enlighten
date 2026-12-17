<script setup lang="ts">
/**
 * The first volunteer panel from PLAN.md, hard-coded until the dashboard builder exists.
 * It binds to the first simulator device; a real room would bind these to the dLive inputs.
 */
import { computed, onMounted, ref, watch } from 'vue';
import ChannelStrip from '../components/panel/ChannelStrip.vue';
import ClockDisplay from '../components/panel/ClockDisplay.vue';
import PowerButton from '../components/panel/PowerButton.vue';
import SourcePicker from '../components/panel/SourcePicker.vue';
import { api } from '../lib/api.ts';
import { live, subscribe } from '../lib/live.ts';

const CHANNELS = [
  { key: 'ch1', label: 'VIP 1', detail: 'Handheld' },
  { key: 'ch2', label: 'VIP 2', detail: 'Handheld' },
  { key: 'ch3', label: 'Headset', detail: 'Pastor' },
  { key: 'ch4', label: 'Video', detail: 'ProPresenter' },
  { key: 'ch5', label: 'Music', detail: 'Mac Mini' },
];

const deviceId = ref<string>();
const loadError = ref<string>();

onMounted(async () => {
  try {
    const devices = await api.devices();
    deviceId.value = devices.find((d) => d.driverId === 'simulator')?.id;
    if (!deviceId.value)
      loadError.value = 'Add a Simulator device on the Devices page to use this panel.';
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error);
  }
});

const entityId = (key: string) =>
  live.site && live.room && deviceId.value
    ? `${live.site.id}/${live.room.id}/${deviceId.value}/${key}`
    : undefined;

const ids = computed(() => ({
  channels: CHANNELS.map((c) => ({ ...c, id: entityId(c.key) })),
  switcher: entityId('switcher'),
  countdown: entityId('countdown'),
  projector: entityId('projector'),
}));

// Subscribe once the ids are known (they depend on the welcome message and the device list).
const all = computed(() => {
  const { channels, switcher, countdown, projector } = ids.value;
  return [...channels.map((c) => c.id), switcher, countdown, projector].filter(
    (id): id is string => id !== undefined,
  );
});
watch(all, (entityIds) => subscribe(entityIds), { immediate: true });
const ready = computed(() => all.value.length > 0);
</script>

<template>
  <main class="flex h-full flex-col gap-4 p-4">
    <p v-if="loadError" class="m-auto max-w-md text-center text-ink-300">{{ loadError }}</p>
    <template v-else-if="ready">
      <div class="grid min-h-0 flex-1 grid-cols-[1fr_minmax(20rem,28rem)] gap-4">
        <div class="grid min-h-0 grid-cols-5 gap-3">
          <ChannelStrip
            v-for="channel in ids.channels"
            :key="channel.key"
            :entity-id="channel.id"
            :label="channel.label"
            :detail="channel.detail"
          />
        </div>
        <div class="flex min-h-0 flex-col gap-4 overflow-y-auto">
          <SourcePicker :entity-id="ids.switcher" label="Screens" tone="live" />
          <ClockDisplay :entity-id="ids.countdown" label="Service countdown" />
          <PowerButton :entity-id="ids.projector" label="Projector" />
        </div>
      </div>
    </template>
  </main>
</template>
