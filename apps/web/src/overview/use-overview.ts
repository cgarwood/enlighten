/**
 * Every room with its devices, entities and routines, kept current. Its structure comes from
 * `/api/overview`; live state comes over the WebSocket.
 */
import { onMounted, ref, watch } from 'vue';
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
  // Rooms, names or devices changed, or config did (scripts' rooms), or a panel locked or opened.
  watch(() => [live.labelsVersion, live.dashboardsVersion, live.panelLocksVersion], load);
  watch(
    () => [...live.devices.keys()].sort().join(),
    () => void load(),
  );

  watch(overview, (o) => {
    if (!o) return;
    subscribe([
      ...o.rooms.flatMap((r) => [
        ...r.entities,
        ...r.routines,
        ...r.checklists,
        ...r.quickActions.map((a) => a.entityId),
      ]),
    ]);
  });

  const snapshot = (id: string) => live.entities.get(id) as EntitySnapshot | undefined;

  return { overview, error, snapshot };
}
