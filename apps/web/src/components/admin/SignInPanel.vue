<script setup lang="ts">
/**
 * Signing a device in to its online account (Spotify), in the device's settings. The account's
 * page opens in a new tab and sends the browser back to a loopback address on the server, which
 * finishes by itself when this browser is on the server's computer. Elsewhere that page can't
 * load, so the admin pastes its address here instead.
 */
import type { DeviceStatus } from '@enlighten/core';
import { computed, ref, watch } from 'vue';
import { api, type DeviceInfo } from '../../lib/api.ts';

const props = defineProps<{
  /** Undefined while the device is being added: it has to be saved first. */
  device: DeviceInfo | undefined;
  label: string;
  help?: string | undefined;
  status?: { status: DeviceStatus; message?: string } | undefined;
}>();
const emit = defineEmits<{ signedIn: [] }>();

const redirectUri = ref<string>();
const started = ref(false);
const pasted = ref('');
const busy = ref(false);
const error = ref<string>();
const done = ref(false);

watch(
  () => props.device?.id,
  async (id) => {
    started.value = false;
    done.value = false;
    error.value = undefined;
    redirectUri.value = undefined;
    if (!id) return;
    try {
      redirectUri.value = (await api.signInInfo(id)).redirectUri;
    } catch {
      // Shown again when signing in starts.
    }
  },
  { immediate: true },
);

const signedOut = computed(() => props.status?.status === 'authentication_failure');

async function begin() {
  if (!props.device) return;
  error.value = undefined;
  done.value = false;
  // Opened now, while the click still counts, then pointed at the page: browsers block a
  // window opened after waiting for the server.
  const tab = window.open('', '_blank');
  try {
    const { url, redirectUri: uri } = await api.beginSignIn(props.device.id);
    redirectUri.value = uri;
    started.value = true;
    if (tab) tab.location.href = url;
    else window.location.assign(url);
  } catch (e) {
    tab?.close();
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function finish() {
  if (!props.device || !pasted.value.trim()) return;
  busy.value = true;
  error.value = undefined;
  try {
    await api.finishSignIn(props.device.id, pasted.value.trim());
    done.value = true;
    started.value = false;
    pasted.value = '';
    emit('signedIn');
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function copy() {
  if (redirectUri.value) await navigator.clipboard?.writeText(redirectUri.value).catch(() => {});
}
</script>

<template>
  <section class="flex flex-col gap-3 rounded-xl border border-ink-700 bg-ink-900/60 p-4">
    <div class="flex items-center justify-between gap-3">
      <h3 class="font-semibold">{{ label }}</h3>
      <span v-if="device && signedOut" class="text-sm text-live">Not signed in</span>
      <span v-else-if="done" class="text-sm text-cue">Signed in</span>
    </div>
    <p v-if="help" class="text-sm text-ink-300">{{ help }}</p>
    <p v-if="!device" class="text-sm text-ink-400">Add the device first, then sign in here.</p>
    <template v-else>
      <div v-if="redirectUri" class="flex flex-col gap-1.5">
        <span class="text-sm text-ink-300">Redirect URI to add to the app, exactly:</span>
        <div class="flex gap-2">
          <code
            class="flex h-11 min-w-0 flex-1 items-center overflow-x-auto rounded-lg border border-ink-600 bg-ink-950 px-3 text-sm whitespace-nowrap select-all"
            >{{ redirectUri }}</code
          >
          <button
            type="button"
            class="h-11 rounded-lg bg-ink-700 transition enabled:hover:bg-ink-600 px-3 text-sm"
            @click="copy"
          >
            Copy
          </button>
        </div>
      </div>
      <button
        type="button"
        class="h-11 self-start rounded-lg bg-accent transition enabled:hover:brightness-110 px-4 font-semibold text-ink-950"
        @click="begin"
      >
        {{ label }}
      </button>
      <template v-if="started">
        <p class="text-sm text-ink-300">
          Sign in on the page that opened and press Agree. If this browser is on the server’s
          computer, that’s all. Otherwise the last page won’t load: copy its whole address from the
          address bar and paste it here.
        </p>
        <form class="flex gap-2" @submit.prevent="finish">
          <input
            v-model="pasted"
            type="url"
            placeholder="http://127.0.0.1:…/api/sign-in/callback?code=…"
            class="h-11 min-w-0 flex-1 rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent"
          />
          <button
            type="submit"
            class="h-11 rounded-lg bg-ink-700 transition enabled:hover:bg-ink-600 px-4 font-semibold disabled:opacity-50"
            :disabled="busy || !pasted.trim()"
          >
            Finish
          </button>
        </form>
      </template>
      <p v-if="error" class="text-sm text-live">{{ error }}</p>
    </template>
  </section>
</template>
