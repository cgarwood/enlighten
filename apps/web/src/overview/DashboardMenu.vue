<script setup lang="ts">
/** Opens one of some dashboards: a single one directly, several from a list. */
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'reka-ui';
import type { DashboardSummary } from '../lib/api.ts';

defineProps<{ dashboards: DashboardSummary[]; label: string }>();

const button =
  'flex h-11 w-full items-center gap-2 rounded-xl border border-ink-600 px-4 text-sm transition hover:border-accent hover:bg-ink-800';
</script>

<template>
  <RouterLink v-if="dashboards.length === 1" :to="`/d/${dashboards[0]!.id}`" :class="button">
    <span class="shrink-0 text-ink-400">Dashboard</span>
    <span class="min-w-0 flex-1 truncate">{{ dashboards[0]!.title }}</span>
    <span class="text-lg leading-none text-ink-400" aria-hidden="true">›</span>
  </RouterLink>
  <DropdownMenuRoot v-else-if="dashboards.length">
    <DropdownMenuTrigger :class="button">
      <span class="min-w-0 flex-1 truncate text-left">{{ label }}</span>
      <span class="text-ink-400">{{ dashboards.length }}</span>
      <span class="text-xs text-ink-400" aria-hidden="true">▾</span>
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        align="start"
        :side-offset="6"
        :collision-padding="12"
        class="z-50 max-h-[min(24rem,var(--reka-dropdown-menu-content-available-height))] w-[var(--reka-dropdown-menu-trigger-width)] overflow-y-auto rounded-xl border border-ink-700 bg-ink-850 p-1 text-sm shadow-xl"
      >
        <DropdownMenuItem v-for="d in dashboards" :key="d.id" as-child>
          <RouterLink
            :to="`/d/${d.id}`"
            class="flex min-h-11 items-center rounded-lg px-3 py-2 outline-none data-[highlighted]:bg-ink-700"
          >
            {{ d.title }}
          </RouterLink>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
