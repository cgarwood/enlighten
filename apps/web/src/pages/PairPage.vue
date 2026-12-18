<script setup lang="ts">
/**
 * A tablet becoming a wall panel: show a code, wait for an admin to enter it, then become the
 * panel. A code that expires is replaced with a new one automatically.
 */
import type { PairingStatus } from '@enlighten/core';
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { api } from '../lib/api.ts';
import { refreshAuth } from '../lib/auth.ts';

const POLL_MS = 2_000;

const router = useRouter();
const pairing = ref<Extract<PairingStatus, { status: 'pending' }>>();
const error = ref<string>();
const now = ref(Date.now());
let pollTimer: number | undefined;
let clockTimer: number | undefined;
let stopped = false;

async function check() {
  try {
    let status = await api.pairingStatus();
    if (status.status === 'expired') status = await api.startPairing();
    if (stopped) return;
    error.value = undefined;
    if (status.status === 'adopted') {
      await refreshAuth();
      await router.replace('/');
      return;
    }
    if (status.status === 'pending') pairing.value = status;
    pollTimer = window.setTimeout(check, POLL_MS);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    pollTimer = window.setTimeout(check, 10 * POLL_MS);
  }
}

onMounted(() => {
  void check();
  clockTimer = window.setInterval(() => (now.value = Date.now()), 1_000);
});
onUnmounted(() => {
  stopped = true;
  window.clearTimeout(pollTimer);
  window.clearInterval(clockTimer);
});

const remaining = computed(() => {
  if (!pairing.value) return '';
  const seconds = Math.max(0, Math.round((pairing.value.expiresAt - now.value) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
});
</script>

<template>
  <main class="flex min-h-full flex-col items-center justify-center gap-8 p-8 text-center">
    <div class="flex max-w-xl flex-col gap-3">
      <h1 class="text-3xl font-semibold">Pair this screen</h1>
      <p class="text-lg text-ink-300">
        An admin can make this screen a wall panel. On a phone or laptop, they open
        <span class="font-semibold text-ink-100">Panels</span> in Enlighten, choose
        <span class="font-semibold text-ink-100">Adopt panel</span> and enter this code.
      </p>
    </div>

    <div
      class="rounded-3xl border border-ink-700 bg-ink-850 px-10 py-8 font-mono text-6xl font-semibold tracking-[0.2em] sm:text-7xl"
      aria-live="polite"
      :aria-label="pairing ? `Pairing code ${pairing.code.split('').join(' ')}` : 'Getting a code'"
    >
      <span v-if="pairing">{{ pairing.code }}</span>
      <span v-else class="text-ink-600">····-····</span>
    </div>

    <p v-if="error" class="text-live" role="alert">{{ error }}</p>
    <p v-else-if="pairing" class="text-ink-400">
      Waiting for an admin · new code in {{ remaining }}
    </p>

    <RouterLink to="/login" class="text-sm text-ink-400 hover:text-ink-100">
      Sign in with an account instead
    </RouterLink>
  </main>
</template>
