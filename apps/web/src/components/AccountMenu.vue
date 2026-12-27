<script setup lang="ts">
/** The signed-in person's menu: change password, sign out. */
import { PASSWORD_MIN_LENGTH } from '@enlighten/core';
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'reka-ui';
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { ApiError, api } from '../lib/api.ts';
import { currentUser, isPanel, signOut } from '../lib/auth.ts';
import AppDialog from './ui/AppDialog.vue';
import TextField from './ui/TextField.vue';

withDefaults(defineProps<{ narrow?: boolean; side?: 'top' | 'bottom' }>(), { side: 'bottom' });

const router = useRouter();

async function doSignOut() {
  await signOut();
  // Signed in on a panel: back to being the panel. Otherwise, to the sign-in page.
  await router.replace(isPanel.value ? '/' : '/login');
}

const changing = ref(false);
const current = ref('');
const next = ref('');
const confirm = ref('');
const errors = ref<Record<string, string>>({});
const done = ref(false);
const busy = ref(false);

function startChange() {
  current.value = next.value = confirm.value = '';
  errors.value = {};
  done.value = false;
  changing.value = true;
}

async function change() {
  errors.value = {};
  if (next.value !== confirm.value) {
    errors.value = { confirm: 'The passwords don’t match' };
    return;
  }
  busy.value = true;
  try {
    await api.changePassword({ currentPassword: current.value, newPassword: next.value });
    done.value = true;
  } catch (error) {
    errors.value =
      error instanceof ApiError && Object.keys(error.fields).length
        ? error.fields
        : { form: error instanceof Error ? error.message : String(error) };
  } finally {
    busy.value = false;
  }
}

const buttonClass = 'h-11 rounded-lg px-4 font-semibold';
const itemClass =
  'flex h-11 cursor-default items-center rounded-lg px-3 outline-none data-[highlighted]:bg-ink-700';
</script>

<template>
  <DropdownMenuRoot v-if="currentUser">
    <DropdownMenuTrigger
      class="flex h-9 min-w-0 items-center gap-2 rounded-md px-3 text-sm text-ink-300 hover:bg-ink-700 hover:text-ink-100"
      :aria-label="narrow ? `Account: ${currentUser.displayName}` : undefined"
    >
      <span class="truncate">
        {{ narrow ? currentUser.displayName.slice(0, 1).toUpperCase() : currentUser.displayName }}
      </span>
      <span v-if="!narrow" aria-hidden="true" class="text-xs">{{
        side === 'top' ? '▴' : '▾'
      }}</span>
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        :side="side"
        :align="side === 'top' ? 'start' : 'end'"
        :side-offset="6"
        class="z-50 min-w-48 rounded-xl border border-ink-700 bg-ink-850 p-1 text-sm shadow-xl"
      >
        <div class="px-3 py-2 text-ink-400">
          Signed in as {{ currentUser.username }} ({{ currentUser.role }})
        </div>
        <DropdownMenuItem :class="itemClass" @select="startChange">
          Change password
        </DropdownMenuItem>
        <DropdownMenuItem :class="itemClass" @select="doSignOut">Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>

  <AppDialog
    v-model:open="changing"
    title="Change password"
    :description="done ? undefined : 'You’ll be signed out on your other devices.'"
  >
    <div v-if="done" class="flex flex-col gap-4">
      <p>Your password is changed.</p>
      <div class="flex justify-end">
        <button
          type="button"
          :class="[buttonClass, 'bg-accent text-ink-950']"
          @click="changing = false"
        >
          Done
        </button>
      </div>
    </div>
    <form v-else class="flex flex-col gap-4" @submit.prevent="change">
      <TextField
        v-model="current"
        label="Current password"
        type="password"
        autocomplete="current-password"
        :error="errors.currentPassword"
        required
        autofocus
      />
      <TextField
        v-model="next"
        label="New password"
        type="password"
        autocomplete="new-password"
        :hint="`At least ${PASSWORD_MIN_LENGTH} characters`"
        :error="errors.newPassword"
        required
      />
      <TextField
        v-model="confirm"
        label="Confirm new password"
        type="password"
        autocomplete="new-password"
        :error="errors.confirm"
        required
      />
      <p v-if="errors.form" class="text-sm text-live">{{ errors.form }}</p>
      <div class="mt-2 flex justify-end gap-2">
        <button type="button" :class="[buttonClass, 'bg-ink-700']" @click="changing = false">
          Cancel
        </button>
        <button
          type="submit"
          :class="[buttonClass, 'bg-accent text-ink-950 disabled:opacity-50']"
          :disabled="busy"
        >
          Change password
        </button>
      </div>
    </form>
  </AppDialog>
</template>
