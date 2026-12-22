<script setup lang="ts">
/** Install Companion modules from their package files, and remove them. */
import type { InstalledModule } from '@enlighten/core';
import { onMounted, ref } from 'vue';
import AppDialog from '../components/ui/AppDialog.vue';
import { api } from '../lib/api.ts';

const modules = ref<InstalledModule[]>();
const problems = ref<string[]>([]);
const loadError = ref<string>();
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function load() {
  try {
    ({ modules: modules.value, problems: problems.value } = await api.modules());
    loadError.value = undefined;
  } catch (error) {
    loadError.value = message(error);
  }
}
onMounted(load);

const buttonClass = 'h-11 rounded-lg px-4 font-semibold';

// --- install --------------------------------------------------------------------------------

/** As on the server, whose refusal a browser may not get to see while it is still sending. */
const MAX_BYTES = 200 * 1024 * 1024;

const picker = ref<HTMLInputElement>();
const file = ref<File>();
const busy = ref(false);
const installError = ref<string>();
const installed = ref<InstalledModule>();

function chosen(event: Event) {
  const input = event.target as HTMLInputElement;
  file.value = input.files?.[0];
  installError.value = undefined;
  // So that choosing the same file again counts as a change.
  input.value = '';
}

async function install() {
  if (!file.value) return;
  if (file.value.size > MAX_BYTES) {
    installError.value = 'The file is larger than 200 MB.';
    return;
  }
  busy.value = true;
  installError.value = undefined;
  try {
    installed.value = await api.installModule(file.value);
    file.value = undefined;
    await load();
  } catch (error) {
    installError.value = message(error);
  } finally {
    busy.value = false;
  }
}

// --- remove ---------------------------------------------------------------------------------

const removing = ref<InstalledModule>();
const removeError = ref<string>();

function startRemove(module: InstalledModule) {
  removing.value = module;
  removeError.value = undefined;
}

async function remove() {
  if (!removing.value) return;
  try {
    await api.removeModule(removing.value.id);
    if (installed.value?.id === removing.value.id) installed.value = undefined;
    removing.value = undefined;
    await load();
  } catch (error) {
    removeError.value = message(error);
  }
}
</script>

<template>
  <main class="mx-auto flex max-w-4xl flex-col gap-6 p-6">
    <header class="flex items-center justify-between gap-4">
      <div>
        <RouterLink to="/admin/devices" class="text-sm text-ink-400 hover:text-ink-100">
          ‹ Devices
        </RouterLink>
        <h1 class="text-2xl font-semibold">Companion modules</h1>
        <p class="text-sm text-ink-400">
          Bitfocus Companion’s modules give basic control of equipment Enlighten has no driver for.
          Each one installed here is a type of device you can add.
        </p>
      </div>
      <button
        type="button"
        :class="[buttonClass, 'shrink-0 bg-accent text-ink-950']"
        @click="picker?.click()"
      >
        Install module
      </button>
      <input
        ref="picker"
        type="file"
        accept=".tgz,.gz,application/gzip"
        class="hidden"
        aria-label="Module package"
        @change="chosen"
      />
    </header>

    <p v-if="loadError" class="text-live">{{ loadError }}</p>
    <p v-if="installed" class="rounded-xl border border-cue/40 bg-cue/10 p-4 text-sm" role="status">
      Installed {{ installed.name }}, version {{ installed.version }}.
      <RouterLink to="/admin/devices" class="font-semibold underline">Add a device</RouterLink>
      of the type “{{ installed.name }} (Companion module)” to use it.
    </p>

    <ul
      v-if="modules"
      class="divide-y divide-ink-700 rounded-xl border border-ink-700 bg-ink-850"
      aria-label="Installed modules"
    >
      <li v-if="modules.length === 0" class="p-6 text-center text-ink-400">
        No modules yet. Install one from its package, a .tgz file.
      </li>
      <li v-for="module in modules" :key="module.id" class="flex items-center gap-4 p-4">
        <div class="min-w-0 flex-1">
          <span class="block truncate font-semibold">{{ module.name }}</span>
          <span class="block truncate text-sm text-ink-400">
            {{ module.id }} {{ module.version }} ·
            {{ module.devices.length ? `used by ${module.devices.join(', ')}` : 'not used' }}
          </span>
          <span v-if="module.needsRestart" class="block text-sm text-pending">
            Restart the server to use this version.
          </span>
        </div>
        <button
          type="button"
          class="h-11 rounded-lg px-3 text-sm text-ink-300 hover:bg-ink-700 hover:text-live"
          @click="startRemove(module)"
        >
          Remove
        </button>
      </li>
    </ul>

    <section
      v-if="problems.length"
      class="rounded-xl border border-pending/40 bg-pending/10 p-4 text-sm"
    >
      <h2 class="font-semibold text-pending">Folders that can’t be used</h2>
      <ul class="mt-1 list-disc pl-5">
        <li v-for="problem in problems" :key="problem">{{ problem }}</li>
      </ul>
    </section>

    <AppDialog
      :open="file !== undefined"
      :title="`Install ${file?.name}?`"
      description="Only install modules you trust, from Companion’s module store or the module’s developers. A module is a program that runs on this server. It can’t read Enlighten’s files, but it can reach anything on the network."
      @update:open="(value: boolean) => !value && !busy && (file = undefined)"
    >
      <p v-if="installError" class="mb-4 text-sm text-live" role="alert">
        Not installed. {{ installError }}
      </p>
      <div class="flex justify-end gap-2">
        <button
          type="button"
          :class="[buttonClass, 'bg-ink-700 disabled:opacity-50']"
          :disabled="busy"
          @click="file = undefined"
        >
          Cancel
        </button>
        <button
          type="button"
          :class="[buttonClass, 'bg-accent text-ink-950 disabled:opacity-50']"
          :disabled="busy"
          @click="install"
        >
          {{ busy ? 'Installing…' : 'Install' }}
        </button>
      </div>
    </AppDialog>

    <AppDialog
      :open="removing !== undefined"
      :title="`Remove ${removing?.name}?`"
      :description="
        removing?.devices.length
          ? `It is used by ${removing.devices.join(', ')}. Remove that under Devices first.`
          : 'No device uses it. You can install it again from its package.'
      "
      @update:open="(value: boolean) => !value && (removing = undefined)"
    >
      <p v-if="removeError" class="mb-4 text-sm text-live" role="alert">{{ removeError }}</p>
      <div class="flex justify-end gap-2">
        <button type="button" :class="[buttonClass, 'bg-ink-700']" @click="removing = undefined">
          {{ removing?.devices.length ? 'Close' : 'Cancel' }}
        </button>
        <button
          v-if="!removing?.devices.length"
          type="button"
          :class="[buttonClass, 'bg-live text-white']"
          @click="remove"
        >
          Remove
        </button>
      </div>
    </AppDialog>
  </main>
</template>
