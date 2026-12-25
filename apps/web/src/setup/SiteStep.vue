<script setup lang="ts">
/** First run, step 2: what the site is called, and its first room. */
import { onMounted, ref } from 'vue';
import TextField from '../components/ui/TextField.vue';
import { api } from '../lib/api.ts';
import { setUpSite } from '../lib/auth.ts';

const siteName = ref('');
const roomName = ref('');
const error = ref<string>();
const busy = ref(false);

onMounted(async () => {
  try {
    const [settings, rooms] = await Promise.all([api.settings(), api.rooms()]);
    // Coming back to this step, or named by the server's environment. The built-in names are
    // only placeholders.
    if (!siteName.value && settings.site.name !== 'My Site') siteName.value = settings.site.name;
    const room = rooms[0]?.name ?? settings.room.name;
    if (!roomName.value && (rooms[0] || room !== 'Main Room')) roomName.value = room;
  } catch {
    // Nothing to fill in; saving will say what is wrong.
  }
});

async function submit() {
  busy.value = true;
  error.value = undefined;
  try {
    await setUpSite({ siteName: siteName.value, roomName: roomName.value });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="flex max-w-md flex-col gap-6" @submit.prevent="submit">
    <header class="flex flex-col gap-2">
      <h1 class="text-2xl font-semibold">Name your site</h1>
      <p class="text-ink-300">Panels show these names, so use what your team calls them.</p>
    </header>
    <div class="flex flex-col gap-4">
      <TextField
        v-model="siteName"
        label="Site"
        placeholder="Hope Chapel"
        hint="Your church, school or venue"
        autocomplete="organization"
        required
        autofocus
      />
      <TextField
        v-model="roomName"
        label="First room"
        placeholder="Main auditorium"
        hint="The room you’ll control first. You can add more rooms later."
        autocomplete="off"
        required
      />
      <p v-if="error" class="text-sm text-live" role="alert">{{ error }}</p>
    </div>
    <button
      type="submit"
      class="h-11 rounded-lg bg-accent font-semibold text-ink-950 disabled:opacity-50"
      :disabled="busy || !siteName.trim() || !roomName.trim()"
    >
      Continue
    </button>
  </form>
</template>
