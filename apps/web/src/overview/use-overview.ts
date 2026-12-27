/**
 * Every room with its devices, entities and routines, kept current. Its structure comes from
 * `/api/overview`; live state comes over the WebSocket.
 */
import { computed, onMounted, ref, watch } from 'vue';
import type { EntitySnapshot, Overview } from '@enlighten/core';
import { api } from '../lib/api.ts';
import { live, subscribe } from '../lib/live.ts';

export function useOverview() {
  const overview = ref<Overview>();
  const error = ref<string>();

  async function load() {
    try {
      overview.value = await api.overview();
      error.value = undefined;
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    }
  }
  onMounted(load);
  // Rooms, names or devices changed, or config did (scripts' rooms, the lock's rules).
  watch(() => [live.labelsVersion, live.dashboardsVersion], load);
  watch(
    () => [...live.devices.keys()].sort().join(),
    () => void load(),
  );

  watch(overview, (o) => {
    if (!o) return;
    subscribe([
      o.lockEntityId,
      ...o.rooms.flatMap((r) => [
        ...r.entities,
        ...r.routines,
        ...r.checklists,
        ...r.quickActions.map((a) => a.entityId),
      ]),
    ]);
  });

  const snapshot = (id: string) => live.entities.get(id) as EntitySnapshot | undefined;

  const lockOn = computed(() => snapshot(overview.value?.lockEntityId ?? '')?.state.switch?.on);
  // Which rooms the lock holds is worked out by the server, so ask again when it turns on or off.
  watch(lockOn, (now, before) => {
    if (before !== undefined && now !== before) void load();
  });

  return { overview, error, lockOn, snapshot };
}
