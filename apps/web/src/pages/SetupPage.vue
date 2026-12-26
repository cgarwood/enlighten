<script setup lang="ts">
/**
 * First run: the first admin account, then the site and its first room, devices and a first
 * dashboard. The server remembers the step, so a reload or another browser carries on there.
 */
import { computed, nextTick, ref, watch } from 'vue';
import { auth } from '../lib/auth.ts';
import AccountStep from '../setup/AccountStep.vue';
import DashboardStep from '../setup/DashboardStep.vue';
import DevicesStep from '../setup/DevicesStep.vue';
import DoneStep from '../setup/DoneStep.vue';
import SiteStep from '../setup/SiteStep.vue';
import StageLights from '../setup/StageLights.vue';

const STEPS = [
  { id: 'account', title: 'Account' },
  { id: 'site', title: 'Site and room' },
  { id: 'devices', title: 'Devices' },
  { id: 'dashboard', title: 'Dashboard' },
] as const;

const step = computed(() => (auth.setupRequired ? 'account' : (auth.setupStep ?? 'done')));
const at = computed(() => {
  const index = STEPS.findIndex((s) => s.id === step.value);
  return index === -1 ? STEPS.length : index;
});
const dashboard = ref<{ id: string; title: string; blank: boolean }>();

const page = ref<HTMLElement>();
const body = ref<HTMLElement>();
watch(step, async () => {
  await nextTick();
  page.value?.scrollIntoView();
  body.value?.querySelector<HTMLElement>('[autofocus]')?.focus();
});
</script>

<template>
  <main
    ref="page"
    class="relative isolate flex min-h-full flex-col items-center gap-8 px-4 py-8 sm:px-6 sm:py-12"
  >
    <StageLights :lit="Math.min(at + 1, STEPS.length)" />
    <div class="flex flex-col items-center gap-6">
      <span class="text-lg font-semibold tracking-wide">Enlighten</span>
      <ol class="flex items-center text-sm" aria-label="Setup steps">
        <li
          v-for="(s, i) in STEPS"
          :key="s.id"
          class="flex items-center gap-2"
          :class="i === at ? 'text-ink-100' : i < at ? 'text-ink-300' : 'text-ink-400'"
          :aria-current="i === at ? 'step' : undefined"
        >
          <span
            v-if="i > 0"
            class="mx-1 h-px w-5 sm:mx-2 sm:w-8"
            :class="i <= at ? 'bg-accent' : 'bg-ink-600'"
          />
          <span
            class="flex h-7 w-7 items-center justify-center rounded-full border text-xs font-semibold"
            :class="
              i < at
                ? 'border-accent bg-ink-900 text-accent'
                : i === at
                  ? 'border-accent bg-accent text-ink-950'
                  : 'border-ink-600 bg-ink-900 text-ink-400'
            "
          >
            {{ i < at ? '✓' : i + 1 }}
          </span>
          <span :class="i === at ? 'font-medium' : 'max-sm:sr-only'">{{ s.title }}</span>
        </li>
      </ol>
    </div>
    <div
      ref="body"
      class="w-full rounded-2xl border border-ink-700 bg-ink-850 p-6 shadow-2xl shadow-black/50 sm:p-8"
      :class="step === 'devices' || step === 'dashboard' ? 'max-w-3xl' : 'max-w-lg'"
    >
      <AccountStep v-if="step === 'account'" />
      <SiteStep v-else-if="step === 'site'" />
      <DevicesStep v-else-if="step === 'devices'" />
      <DashboardStep v-else-if="step === 'dashboard'" @done="dashboard = $event" />
      <DoneStep v-else :dashboard="dashboard" />
    </div>
  </main>
</template>
