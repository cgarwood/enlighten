<script setup lang="ts">
/** First run, step 1: the first admin account. */
import { PASSWORD_MIN_LENGTH } from '@enlighten/core';
import { ref } from 'vue';
import TextField from '../components/ui/TextField.vue';
import { ApiError } from '../lib/api.ts';
import { setUp } from '../lib/auth.ts';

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
      username: username.value,
      password: password.value,
      ...(displayName.value.trim() ? { displayName: displayName.value } : {}),
    });
  } catch (e) {
    if (e instanceof ApiError) errors.value = e.fields;
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="flex flex-col gap-6" @submit.prevent="submit">
    <header class="flex flex-col gap-2">
      <h1 class="text-2xl font-semibold">Welcome to Enlighten</h1>
      <p class="text-ink-300">
        First, create an initial administrator account. This account will have full access to manage
        the system. Additional users can be added later.
      </p>
    </header>
    <div class="flex flex-col gap-4">
      <TextField
        v-model="displayName"
        label="Your name (optional)"
        autocomplete="name"
        :error="errors.displayName"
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
    </div>
    <button
      type="submit"
      class="h-11 rounded-lg bg-accent transition enabled:hover:brightness-110 font-semibold text-ink-950 disabled:opacity-50"
      :disabled="busy"
    >
      Create account
    </button>
  </form>
</template>
