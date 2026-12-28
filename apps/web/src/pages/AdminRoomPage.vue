<script setup lang="ts">
/** One room: its name, the quick actions on its overview card, and what is in it. */
import type { PanelInfo, RoomInfo } from '@enlighten/core';
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppDialog from '../components/ui/AppDialog.vue';
import { editorApi, type EntityInfo } from '../editor/api.ts';
import { api, type DeviceInfo } from '../lib/api.ts';
import { useRooms } from '../lib/rooms.ts';

const route = useRoute();
const router = useRouter();
const rooms = useRooms();
const room = computed<RoomInfo | undefined>(() => rooms.list.find((r) => r.id === route.params.id));

const allDevices = ref<DeviceInfo[]>([]);
const allPanels = ref<PanelInfo[]>([]);
const candidates = ref<EntityInfo[]>([]);
const loaded = ref(false);
const error = ref<string>();
const devices = computed(() => allDevices.value.filter((d) => d.room === room.value?.id));
const panels = computed(() => allPanels.value.filter((p) => p.room === room.value?.id));

onMounted(async () => {
  void rooms.reload();
  [allDevices.value, allPanels.value, candidates.value] = await Promise.all([
    api.devices().catch(() => []),
    api.panels().catch(() => []),
    editorApi.entities().catch(() => []),
  ]);
  loaded.value = true;
});

async function update(body: { name?: string; quickActions?: string[] }): Promise<boolean> {
  if (!room.value) return false;
  error.value = undefined;
  try {
    await api.updateRoom(room.value.id, body);
    await rooms.reload();
    return true;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    return false;
  }
}

async function rename(event: Event) {
  const input = event.target as HTMLInputElement;
  const before = room.value?.name ?? '';
  const name = input.value.trim();
  if (name === before || !name || !(await update({ name })))
    input.value = room.value?.name ?? before;
}

// --- quick actions ----------------------------------------------------------------------------

/** What a quick action can be: scripts, scenes and anything that fires. */
const pressable = computed(() =>
  candidates.value
    .filter((e) => e.capabilities.includes('run') || e.capabilities.includes('trigger'))
    .filter((e) => !room.value?.quickActions.includes(e.id))
    .sort((a, b) => a.name.localeCompare(b.name)),
);
/** This room's own first, then the rest. */
const choices = computed(() => {
  const own = pressable.value.filter((e) => e.room?.id === room.value?.id);
  const rest = pressable.value.filter((e) => e.room?.id !== room.value?.id);
  return [
    { label: room.value?.name ?? '', entities: own },
    { label: own.length ? 'Everything else' : 'Scripts and scenes', entities: rest },
  ].filter((group) => group.entities.length);
});
const nameOf = (id: string) => candidates.value.find((e) => e.id === id)?.name ?? id;

function addAction(event: Event) {
  const select = event.target as HTMLSelectElement;
  const id = select.value;
  select.value = '';
  if (id && room.value) void update({ quickActions: [...room.value.quickActions, id] });
}
function moveAction(index: number, by: -1 | 1) {
  const ids = [...room.value!.quickActions];
  const [moved] = ids.splice(index, 1);
  ids.splice(index + by, 0, moved!);
  void update({ quickActions: ids });
}
function removeAction(id: string) {
  void update({ quickActions: room.value!.quickActions.filter((x) => x !== id) });
}

// --- remove -----------------------------------------------------------------------------------

const removing = ref(false);
const removeText = computed(() => {
  const n = devices.value.length;
  if (!n) return 'Nothing else is removed.';
  return `${n === 1 ? 'Its device stays' : `Its ${n} devices stay`}, but in no room.`;
});
async function remove() {
  error.value = undefined;
  try {
    await api.removeRoom(room.value!.id);
    await router.replace('/admin/rooms');
    await rooms.reload();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
  removing.value = false;
}

const inputClass =
  'h-11 w-full min-w-0 rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent';
const iconButton =
  'h-11 w-11 shrink-0 rounded-lg text-ink-300 hover:bg-ink-700 disabled:opacity-30';
const cardClass = 'flex flex-col gap-3 rounded-xl border border-ink-700 bg-ink-850 p-4';
</script>

<template>
  <main class="mx-auto flex max-w-4xl flex-col gap-6 p-4 sm:p-6">
    <header class="flex flex-col gap-1">
      <RouterLink to="/admin/rooms" class="self-start py-1 text-sm text-accent">‹ Rooms</RouterLink>
      <h1 v-if="room" class="text-2xl font-semibold">{{ room.name }}</h1>
    </header>

    <p v-if="error" class="text-live" role="alert">{{ error }}</p>
    <p v-if="!room && rooms.loaded" class="text-ink-400">There is no such room.</p>

    <template v-if="room">
      <section :class="cardClass">
        <label class="flex flex-col gap-1.5">
          <span class="text-sm text-ink-300">Name</span>
          <input
            :value="room.name"
            type="text"
            maxlength="200"
            :class="inputClass"
            @change="rename"
            @keydown.enter="($event.target as HTMLInputElement).blur()"
          />
        </label>
        <p class="text-sm text-ink-400">
          Dashboards and automations call it
          <code class="rounded bg-ink-800 px-1.5 py-0.5 text-ink-300">{{ room.id }}</code>, which
          stays the same when you rename it.
        </p>
      </section>

      <section :class="cardClass">
        <div>
          <h2 class="font-semibold">Quick actions</h2>
          <p class="text-sm text-ink-400">
            Buttons on the room’s card, on the home page and the
            <RouterLink to="/overview" class="text-accent">building overview</RouterLink>.
          </p>
        </div>
        <ul v-if="room.quickActions.length" class="flex flex-col gap-1.5">
          <li
            v-for="(id, index) in room.quickActions"
            :key="id"
            class="flex items-center rounded-lg bg-ink-800 pl-3"
          >
            <span class="min-w-0 flex-1 truncate" :title="id">{{ nameOf(id) }}</span>
            <template v-if="room.quickActions.length > 1">
              <button
                type="button"
                :class="iconButton"
                :disabled="index === 0"
                :aria-label="`Move ${nameOf(id)} up`"
                @click="moveAction(index, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                :class="iconButton"
                :disabled="index === room.quickActions.length - 1"
                :aria-label="`Move ${nameOf(id)} down`"
                @click="moveAction(index, 1)"
              >
                ↓
              </button>
            </template>
            <button
              type="button"
              :class="[iconButton, 'hover:text-live']"
              :aria-label="`Remove ${nameOf(id)}`"
              @click="removeAction(id)"
            >
              ✕
            </button>
          </li>
        </ul>
        <select
          v-if="choices.length"
          :class="inputClass"
          aria-label="Add a quick action"
          @change="addAction"
        >
          <option value="">Add a script or scene…</option>
          <optgroup v-for="group in choices" :key="group.label" :label="group.label">
            <option v-for="e in group.entities" :key="e.id" :value="e.id">{{ e.name }}</option>
          </optgroup>
        </select>
        <p v-else-if="loaded && !room.quickActions.length" class="text-sm text-ink-400">
          There are no scripts or scenes yet. Make one under
          <RouterLink to="/admin/automations" class="text-accent">Automations</RouterLink>.
        </p>
      </section>

      <div class="grid gap-6 md:grid-cols-2">
        <section :class="cardClass">
          <div class="flex items-baseline justify-between gap-2">
            <h2 class="font-semibold">Devices</h2>
            <RouterLink to="/admin/devices" class="text-sm text-accent">Manage</RouterLink>
          </div>
          <ul v-if="devices.length" class="flex flex-col gap-1">
            <li v-for="d in devices" :key="d.id" class="truncate text-ink-300">{{ d.label }}</li>
          </ul>
          <p v-else-if="loaded" class="text-sm text-ink-400">
            None yet. Choose this room when you add or edit a device.
          </p>
        </section>
        <section :class="cardClass">
          <div class="flex items-baseline justify-between gap-2">
            <h2 class="font-semibold">Panels</h2>
            <RouterLink to="/admin/panels" class="text-sm text-accent">Manage</RouterLink>
          </div>
          <ul v-if="panels.length" class="flex flex-col gap-1">
            <li v-for="p in panels" :key="p.id" class="truncate">
              <RouterLink
                :to="`/admin/panels/${encodeURIComponent(p.id)}`"
                class="text-ink-300 hover:text-ink-100"
              >
                {{ p.name }}
              </RouterLink>
            </li>
          </ul>
          <p v-else-if="loaded" class="text-sm text-ink-400">
            None yet. A panel with this home room opens its dashboard first.
          </p>
        </section>
      </div>

      <button
        type="button"
        class="h-11 self-start rounded-lg px-4 text-live hover:bg-live/10"
        @click="removing = true"
      >
        Remove room
      </button>

      <AppDialog v-model:open="removing" :title="`Remove ${room.name}?`" :description="removeText">
        <div class="flex justify-end gap-2">
          <button
            type="button"
            class="h-11 rounded-lg bg-ink-700 px-4 font-semibold"
            @click="removing = false"
          >
            Cancel
          </button>
          <button
            type="button"
            class="h-11 rounded-lg bg-live px-4 font-semibold text-white"
            @click="remove"
          >
            Remove
          </button>
        </div>
      </AppDialog>
    </template>
  </main>
</template>
