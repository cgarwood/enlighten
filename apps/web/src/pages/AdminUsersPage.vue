<script setup lang="ts">
/** People who sign in: add, edit (name, role, password, disabled) and remove them. */
import { PASSWORD_MIN_LENGTH, type UserInfo, type UserRole } from '@enlighten/core';
import { SwitchRoot, SwitchThumb } from 'reka-ui';
import { onMounted, ref } from 'vue';
import AppDialog from '../components/ui/AppDialog.vue';
import TextField from '../components/ui/TextField.vue';
import { ApiError, api } from '../lib/api.ts';
import { currentUser } from '../lib/auth.ts';

const ROLES: { id: UserRole; label: string; description: string }[] = [
  { id: 'technician', label: 'Technician', description: 'Runs panels' },
  { id: 'admin', label: 'Admin', description: 'Runs panels and configures everything' },
];
const roleLabel = (role: UserRole) => ROLES.find((r) => r.id === role)?.label ?? role;

const users = ref<UserInfo[]>([]);
const loadError = ref<string>();

async function load() {
  try {
    users.value = await api.users();
    loadError.value = undefined;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error);
  }
}
onMounted(load);

const buttonClass = 'h-11 rounded-lg px-4 font-semibold';

// --- add / edit -----------------------------------------------------------------------------

const open = ref(false);
const editing = ref<UserInfo>();
const username = ref('');
const displayName = ref('');
const role = ref<UserRole>('technician');
const disabled = ref(false);
const password = ref('');
const errors = ref<Record<string, string>>({});
const formError = ref<string>();
const busy = ref(false);

function startAdd() {
  editing.value = undefined;
  username.value = '';
  displayName.value = '';
  role.value = 'technician';
  disabled.value = false;
  password.value = '';
  errors.value = {};
  formError.value = undefined;
  open.value = true;
}

function startEdit(user: UserInfo) {
  editing.value = user;
  username.value = user.username;
  displayName.value = user.displayName;
  role.value = user.role;
  disabled.value = user.disabled;
  password.value = '';
  errors.value = {};
  formError.value = undefined;
  open.value = true;
}

async function save() {
  busy.value = true;
  errors.value = {};
  formError.value = undefined;
  try {
    if (editing.value) {
      await api.updateUser(editing.value.id, {
        displayName: displayName.value,
        role: role.value,
        disabled: disabled.value,
        // Blank keeps the current password.
        ...(password.value ? { password: password.value } : {}),
      });
    } else {
      await api.createUser({
        username: username.value,
        role: role.value,
        password: password.value,
        ...(displayName.value.trim() ? { displayName: displayName.value } : {}),
      });
    }
    open.value = false;
    await load();
  } catch (error) {
    if (error instanceof ApiError) errors.value = error.fields;
    formError.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
}

// --- remove ---------------------------------------------------------------------------------

const removing = ref<UserInfo>();
const removeError = ref<string>();
async function remove() {
  if (!removing.value) return;
  try {
    await api.removeUser(removing.value.id);
    removing.value = undefined;
    await load();
  } catch (error) {
    removeError.value = error instanceof Error ? error.message : String(error);
  }
}
</script>

<template>
  <main class="mx-auto flex max-w-4xl flex-col gap-6 p-6">
    <header class="flex items-center justify-between gap-4">
      <div>
        <h1 class="text-2xl font-semibold">Users</h1>
        <p class="text-sm text-ink-400">People who sign in from a phone, laptop or desktop.</p>
      </div>
      <button
        type="button"
        :class="[buttonClass, 'shrink-0 bg-accent text-ink-950']"
        @click="startAdd"
      >
        Add user
      </button>
    </header>

    <p v-if="loadError" class="text-live">{{ loadError }}</p>

    <ul class="divide-y divide-ink-700 rounded-xl border border-ink-700 bg-ink-850">
      <li v-for="user in users" :key="user.id" class="flex items-center gap-4 p-4">
        <button type="button" class="min-w-0 flex-1 text-left" @click="startEdit(user)">
          <span class="block truncate font-semibold">
            {{ user.displayName }}
            <span v-if="user.id === currentUser?.id" class="font-normal text-ink-400">(you)</span>
          </span>
          <span class="block truncate text-sm text-ink-400">{{ user.username }}</span>
        </button>
        <span
          v-if="user.disabled"
          class="rounded-full bg-ink-700 px-2.5 py-1 text-xs font-semibold text-ink-300"
        >
          Disabled
        </span>
        <span
          class="rounded-full px-2.5 py-1 text-xs font-semibold"
          :class="user.role === 'admin' ? 'bg-accent/15 text-accent' : 'bg-ink-700 text-ink-300'"
        >
          {{ roleLabel(user.role) }}
        </span>
        <button
          type="button"
          class="h-11 rounded-lg px-3 text-sm text-ink-300 hover:bg-ink-700 hover:text-live"
          @click="
            removing = user;
            removeError = undefined;
          "
        >
          Remove
        </button>
      </li>
    </ul>

    <AppDialog
      v-model:open="open"
      :title="editing ? `Edit ${editing.displayName}` : 'Add user'"
      :description="
        editing && editing.id !== currentUser?.id
          ? 'Changing the role or password, or disabling, signs them out everywhere.'
          : undefined
      "
    >
      <form class="flex flex-col gap-4" @submit.prevent="save">
        <TextField
          v-if="!editing"
          v-model="username"
          label="Username"
          autocomplete="off"
          :error="errors.username"
          required
          autofocus
        />
        <TextField v-model="displayName" label="Name" :error="errors.displayName" />
        <fieldset class="flex flex-col gap-1.5">
          <legend class="mb-1.5 text-sm text-ink-300">Role</legend>
          <label
            v-for="r in ROLES"
            :key="r.id"
            class="flex min-h-11 items-center gap-3 rounded-lg border border-ink-600 px-3 has-[:checked]:border-accent"
          >
            <input
              v-model="role"
              type="radio"
              name="role"
              :value="r.id"
              class="accent-[var(--color-accent)]"
            />
            <span>
              <span class="font-semibold">{{ r.label }}</span>
              <span class="text-sm text-ink-400"> · {{ r.description }}</span>
            </span>
          </label>
        </fieldset>
        <TextField
          v-model="password"
          :label="editing ? 'New password (leave blank to keep)' : 'Password'"
          type="password"
          autocomplete="new-password"
          :hint="`At least ${PASSWORD_MIN_LENGTH} characters`"
          :error="errors.password"
          :required="!editing"
        />
        <label v-if="editing" class="flex min-h-11 items-center justify-between gap-3">
          <span>
            <span class="block">Disabled</span>
            <span class="block text-sm text-ink-400">Can’t sign in; signed out everywhere</span>
          </span>
          <SwitchRoot
            v-model="disabled"
            class="relative h-7 w-12 shrink-0 rounded-full bg-ink-600 transition-colors data-[state=checked]:bg-live"
          >
            <SwitchThumb
              class="block h-6 w-6 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-[22px]"
            />
          </SwitchRoot>
        </label>
        <p v-if="formError && !Object.keys(errors).length" class="text-sm text-live">
          {{ formError }}
        </p>
        <div class="mt-2 flex justify-end gap-2">
          <button type="button" :class="[buttonClass, 'bg-ink-700']" @click="open = false">
            Cancel
          </button>
          <button
            type="submit"
            :class="[buttonClass, 'bg-accent text-ink-950 disabled:opacity-50']"
            :disabled="busy"
          >
            {{ editing ? 'Save' : 'Add' }}
          </button>
        </div>
      </form>
    </AppDialog>

    <AppDialog
      :open="removing !== undefined"
      :title="`Remove ${removing?.displayName}?`"
      description="They are signed out everywhere and can’t sign in again."
      @update:open="(value: boolean) => !value && (removing = undefined)"
    >
      <p v-if="removeError" class="mb-4 text-sm text-live">{{ removeError }}</p>
      <div class="flex justify-end gap-2">
        <button type="button" :class="[buttonClass, 'bg-ink-700']" @click="removing = undefined">
          Cancel
        </button>
        <button type="button" :class="[buttonClass, 'bg-live text-white']" @click="remove">
          Remove
        </button>
      </div>
    </AppDialog>
  </main>
</template>
