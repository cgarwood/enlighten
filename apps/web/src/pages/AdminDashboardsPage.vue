<script setup lang="ts">
/**
 * Dashboards are written as YAML files; this page lists what loaded and every problem the
 * server found, with the file and line, and refreshes when the files change.
 */
import { computed, onMounted, ref, watch } from 'vue';
import type { Issue } from '@enlighten/core/dashboard';
import { api, type DashboardSummary } from '../lib/api.ts';
import { live } from '../lib/live.ts';

const dashboards = ref<DashboardSummary[]>([]);
const issues = ref<Issue[]>([]);
const loadedAt = ref(0);
const error = ref<string>();

async function load() {
  try {
    const [list, result] = await Promise.all([api.dashboards(), api.dashboardIssues()]);
    dashboards.value = list;
    issues.value = result.issues;
    loadedAt.value = result.loadedAt;
    error.value = undefined;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(load);
watch(() => live.dashboardsVersion, load);

const errors = computed(() => issues.value.filter((i) => i.severity === 'error').length);
const where = (issue: Issue) =>
  [issue.file && `${issue.file}${issue.line ? `:${issue.line}` : ''}`, issue.path]
    .filter(Boolean)
    .join(' · ');
</script>

<template>
  <main class="mx-auto w-full max-w-4xl space-y-8 p-6">
    <section>
      <h1 class="mb-1 text-xl font-semibold">Dashboards</h1>
      <p class="mb-4 text-sm text-ink-400">
        Edit the YAML in the server's dashboards folder; panels update when you save.
        <template v-if="loadedAt"
          >Last loaded {{ new Date(loadedAt).toLocaleTimeString() }}.</template
        >
      </p>
      <p v-if="error" class="text-live">{{ error }}</p>
      <ul class="grid gap-2 sm:grid-cols-2">
        <li v-for="d in dashboards" :key="d.id">
          <RouterLink
            :to="`/d/${d.id}`"
            class="flex items-center justify-between rounded-xl border border-ink-700 bg-ink-850 px-4 py-3 hover:border-ink-600"
          >
            <span class="font-semibold">{{ d.title }}</span>
            <span class="font-mono text-xs text-ink-400">{{ d.id }}</span>
          </RouterLink>
        </li>
      </ul>
    </section>

    <section>
      <h2 class="mb-3 text-lg font-semibold">
        Problems
        <span class="text-sm font-normal text-ink-400">
          {{
            issues.length
              ? `${errors} error${errors === 1 ? '' : 's'}, ${issues.length - errors} warning${issues.length - errors === 1 ? '' : 's'}`
              : 'none'
          }}
        </span>
      </h2>
      <ul class="space-y-2">
        <li
          v-for="(issue, i) in issues"
          :key="i"
          class="rounded-lg border px-4 py-3"
          :class="
            issue.severity === 'error'
              ? 'border-live/50 bg-live/10'
              : 'border-pending/40 bg-pending/10'
          "
        >
          <div class="font-mono text-xs text-ink-300">
            {{ issue.dashboard ? `${issue.dashboard} · ` : '' }}{{ where(issue) }}
          </div>
          <div>{{ issue.message }}</div>
        </li>
      </ul>
    </section>
  </main>
</template>
