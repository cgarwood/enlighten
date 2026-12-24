<script setup lang="ts">
/**
 * The start page: a wall panel, or anyone with a single dashboard, goes straight to it (a
 * panel to its home room's first, if it has one); a person with several picks one, room by
 * room.
 */
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, type DashboardSummary } from '../lib/api.ts';
import { auth, isAdmin } from '../lib/auth.ts';
import { useRooms } from '../lib/rooms.ts';

const router = useRouter();
const rooms = useRooms();
const dashboards = ref<DashboardSummary[]>();
const error = ref<string>();

onMounted(async () => {
  try {
    const list = await api.dashboards();
    const principal = auth.principal;
    const home = principal?.kind === 'panel' ? principal.panel.room : undefined;
    const first = list.find((d) => home !== undefined && d.room?.id === home) ?? list[0];
    if (first && (list.length === 1 || auth.principal?.kind === 'panel')) {
      await router.replace(`/d/${first.id}`);
      return;
    }
    dashboards.value = list;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
});

/** Dashboards by room, in the rooms' order (Admin › Rooms); those for no room last. */
const groups = computed(() => {
  const out = new Map<string, { title: string | undefined; items: DashboardSummary[] }>();
  for (const d of dashboards.value ?? []) {
    const key = d.room?.id ?? '';
    if (!out.has(key)) out.set(key, { title: d.room?.name, items: [] });
    out.get(key)!.items.push(d);
  }
  const order = (key: string) => {
    const index = rooms.list.findIndex((r) => r.id === key);
    return key === '' ? Infinity : index === -1 ? rooms.list.length : index;
  };
  return [...out.entries()].sort(([a], [b]) => order(a) - order(b)).map(([, g]) => g);
});
const titled = computed(() => groups.value.some((g) => g.title));
</script>

<template>
  <main class="mx-auto w-full max-w-3xl p-6">
    <p v-if="error" class="text-live">{{ error }}</p>
    <template v-else-if="dashboards">
      <div class="mb-4 flex items-center justify-between gap-3">
        <h1 class="text-xl font-semibold">Dashboards</h1>
        <RouterLink to="/overview" class="text-sm text-accent">Building overview</RouterLink>
      </div>
      <template v-if="dashboards.length">
        <section v-for="(g, gi) in groups" :key="gi" class="mb-6">
          <h2 v-if="titled" class="mb-2 text-sm font-medium text-ink-300">
            {{ g.title ?? 'Other dashboards' }}
          </h2>
          <ul class="grid gap-3 sm:grid-cols-2">
            <li v-for="d in g.items" :key="d.id">
              <RouterLink
                :to="`/d/${d.id}`"
                class="block rounded-xl border border-ink-700 bg-ink-850 p-5 text-lg font-semibold hover:border-ink-600"
              >
                {{ d.title }}
              </RouterLink>
            </li>
          </ul>
        </section>
      </template>
      <p v-else class="text-ink-300">
        No dashboards yet.
        <template v-if="isAdmin">
          Add one as YAML in the dashboards folder (see
          <span class="font-mono">docs/dashboards.md</span>), or check
          <RouterLink to="/admin/dashboards" class="text-accent">Dashboards</RouterLink> for
          problems.
        </template>
      </p>
      <p class="mt-8 text-sm text-ink-400">
        The original hard-coded panel is still at
        <RouterLink to="/classic" class="text-accent">/classic</RouterLink>.
      </p>
    </template>
  </main>
</template>
