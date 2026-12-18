<script setup lang="ts">
/** First run: create the first admin account with the setup code from the server log. */
import { PASSWORD_MIN_LENGTH } from '@enlighten/core';
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import TextField from '../components/ui/TextField.vue';
import { ApiError } from '../lib/api.ts';
import { setUp } from '../lib/auth.ts';

const router = useRouter();
const setupCode = ref('');
const username = ref('');
const displayName = ref('');
const password = ref('');
const confirm = ref('');
const errors = ref<Record<string, string>>({});
const error = ref<string>();
const busy = ref(false);

async function submit() {
  errors.value = {};
  error.value = undefined;
  if (password.value !== confirm.value) {
    errors.value = { confirm: 'The passwords don’t match' };
    return;
  }
  busy.value = true;
  try {
    await setUp({
      setupCode: setupCode.value,
      username: username.value,
      password: password.value,
      ...(displayName.value.trim() ? { displayName: displayName.value } : {}),
    });
    await router.replace('/admin/devices');
  } catch (e) {
    if (e instanceof ApiError) errors.value = e.fields;
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="flex min-h-full items-center justify-center p-6">
    <div class="flex w-full max-w-md flex-col gap-6">
      <div class="flex flex-col gap-2">
        <h1 class="text-2xl font-semibold">Set up Enlighten</h1>
        <p class="text-ink-300">
          Create the first admin account. You’ll need the setup code that the server wrote to its
          log when it started, for example with
          <code class="text-ink-100">docker compose logs</code>.
        </p>
      </div>
      <form class="flex flex-col gap-4" @submit.prevent="submit">
        <TextField
          v-model="setupCode"
          label="Setup code"
          placeholder="XXXX-XXXX-XXXX"
          autocomplete="off"
          :error="errors.setupCode"
          code
          required
          autofocus
        />
        <TextField
          v-model="username"
          label="Username"
          autocomplete="username"
          :error="errors.username"
          required
        />
        <TextField
          v-model="displayName"
          label="Your name (optional)"
          autocomplete="name"
          :error="errors.displayName"
        />
        <TextField
          v-model="password"
          label="Password"
          type="password"
          autocomplete="new-password"
          :hint="`At least ${PASSWORD_MIN_LENGTH} characters`"
          :error="errors.password"
          required
        />
        <TextField
          v-model="confirm"
          label="Confirm password"
          type="password"
          autocomplete="new-password"
          :error="errors.confirm"
          required
        />
        <p v-if="error && !Object.keys(errors).length" class="text-sm text-live" role="alert">
          {{ error }}
        </p>
        <button
          type="submit"
          class="h-11 rounded-lg bg-accent font-semibold text-ink-950 disabled:opacity-50"
          :disabled="busy"
        >
          Create admin account
        </button>
      </form>
    </div>
  </main>
</template>
