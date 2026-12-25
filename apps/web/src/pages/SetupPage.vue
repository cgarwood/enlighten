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

const body = ref<HTMLElement>();
watch(step, async () => {
  await nextTick();
  window.scrollTo(0, 0);
  body.value?.querySelector<HTMLElement>('[autofocus]')?.focus();
});
</script>

<template>
  <main class="mx-auto flex w-full max-w-3xl flex-col gap-10 px-6 pt-8">
    <div class="flex flex-wrap items-center justify-between gap-x-8 gap-y-4">
      <span class="font-semibold tracking-wide">Enlighten</span>
      <ol class="flex items-center gap-2 text-sm sm:gap-4" aria-label="Setup steps">
        <li
          v-for="(s, i) in STEPS"
          :key="s.id"
          class="flex items-center gap-2"
          :class="i === at ? 'text-ink-100' : 'text-ink-400'"
          :aria-current="i === at ? 'step' : undefined"
        >
          <span
            class="flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold"
            :class="
              i < at
                ? 'bg-cue/15 text-cue'
                : i === at
                  ? 'bg-accent text-ink-950'
                  : 'bg-ink-800 text-ink-400'
            "
          >
            {{ i < at ? '✓' : i + 1 }}
          </span>
          <span :class="i === at ? '' : 'max-sm:sr-only'">{{ s.title }}</span>
        </li>
      </ol>
    </div>
    <div ref="body" class="pb-6">
      <AccountStep v-if="step === 'account'" />
      <SiteStep v-else-if="step === 'site'" />
      <DevicesStep v-else-if="step === 'devices'" />
      <DashboardStep v-else-if="step === 'dashboard'" @done="dashboard = $event" />
      <DoneStep v-else :dashboard="dashboard" />
    </div>
  </main>
</template>
