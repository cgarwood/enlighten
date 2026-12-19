<script setup lang="ts">
/**
 * The start page: a wall panel, or anyone with a single dashboard, goes straight to it; a
 * person with several picks one.
 */
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, type DashboardSummary } from '../lib/api.ts';
import { auth, isAdmin } from '../lib/auth.ts';

const router = useRouter();
const dashboards = ref<DashboardSummary[]>();
const error = ref<string>();

onMounted(async () => {
  try {
    const list = await api.dashboards();
    const first = list[0];
    if (first && (list.length === 1 || auth.principal?.kind === 'panel')) {
      await router.replace(`/d/${first.id}`);
      return;
    }
    dashboards.value = list;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
});
</script>

<template>
  <main class="mx-auto w-full max-w-3xl p-6">
    <p v-if="error" class="text-live">{{ error }}</p>
    <template v-else-if="dashboards">
      <h1 class="mb-4 text-xl font-semibold">Dashboards</h1>
      <ul v-if="dashboards.length" class="grid gap-3 sm:grid-cols-2">
        <li v-for="d in dashboards" :key="d.id">
          <RouterLink
            :to="`/d/${d.id}`"
            class="block rounded-xl border border-ink-700 bg-ink-850 p-5 text-lg font-semibold hover:border-ink-600"
          >
            {{ d.title }}
          </RouterLink>
        </li>
      </ul>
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
