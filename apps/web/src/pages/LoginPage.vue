<script setup lang="ts">
/** Sign in for people. Wall panels don't sign in: they pair instead (PairPage). */
import { ref } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import TextField from '../components/ui/TextField.vue';
import { signIn } from '../lib/auth.ts';
import { afterSignIn } from '../lib/navigation.ts';

const route = useRoute();
const router = useRouter();
const username = ref('');
const password = ref('');
const error = ref<string>();
const busy = ref(false);

async function submit() {
  busy.value = true;
  error.value = undefined;
  try {
    await signIn(username.value, password.value);
    await router.replace(afterSignIn(route.query.next));
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    password.value = '';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="flex min-h-full items-center justify-center p-6">
    <div class="flex w-full max-w-sm flex-col gap-6">
      <h1 class="text-2xl font-semibold">Sign in to Enlighten</h1>
      <form class="flex flex-col gap-4" @submit.prevent="submit">
        <TextField v-model="username" label="Username" autocomplete="username" required autofocus />
        <TextField
          v-model="password"
          label="Password"
          type="password"
          autocomplete="current-password"
          required
        />
        <p v-if="error" class="text-sm text-live" role="alert">{{ error }}</p>
        <button
          type="submit"
          class="h-11 rounded-lg bg-accent font-semibold text-ink-950 disabled:opacity-50"
          :disabled="busy"
        >
          Sign in
        </button>
      </form>
      <RouterLink to="/pair" class="text-sm text-ink-400 hover:text-ink-100">
        Setting up a wall panel? Pair this screen instead →
      </RouterLink>
    </div>
  </main>
</template>
