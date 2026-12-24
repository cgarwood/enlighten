<script setup lang="ts">
/**
 * Friendly names and rooms or zones of entities: panels show "Pastor mic" instead of "Input 3",
 * and pickers group entities by zone. Names are kept while a device is offline.
 */
import type { EntityListing, Zone } from '@enlighten/core';
import { slugify } from '@enlighten/core';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../lib/api.ts';
import { live } from '../lib/live.ts';

const route = useRoute();
const router = useRouter();

const zones = ref<Zone[]>([]);
const entities = ref<EntityListing[]>([]);
const loadError = ref<string>();
const loaded = ref(false);

async function load() {
  try {
    const result = await api.entities();
    zones.value = result.zones;
    entities.value = result.entities;
    loadError.value = undefined;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error);
  }
  loaded.value = true;
}
onMounted(load);
// Another admin changed a name, or a device came or went with its entities.
watch(() => live.labelsVersion, load);
watch(() => [...live.devices.entries()].map(([id, s]) => `${id}:${s.status}`).join(), load);

// --- filters --------------------------------------------------------------------------------

const search = ref('');
/** A device id, or '' for all. Kept in the address, so Admin › Devices can link to one. */
const deviceFilter = computed({
  get: () => (typeof route.query.device === 'string' ? route.query.device : ''),
  set: (device: string) =>
    void router.replace({ query: { ...route.query, device: device || undefined } }),
});
/** A zone id, 'none' for entities in no zone, or '' for all. */
const zoneFilter = ref('');

const devices = computed(() => {
  const byId = new Map(entities.value.map((e) => [e.deviceId, e.deviceLabel]));
  return [...byId]
    .map(([id, label]) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
});

const zoneName = (id: string | undefined) => zones.value.find((z) => z.id === id)?.name;

/** `device/key`, as dashboards and automations refer to it. */
const refOf = (e: EntityListing) => `${slugify(e.deviceLabel)}/${e.key}`;

const shown = computed(() => {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  return entities.value
    .filter((e) => !deviceFilter.value || e.deviceId === deviceFilter.value)
    .filter((e) =>
      zoneFilter.value === 'none' ? !e.zone : !zoneFilter.value || e.zone === zoneFilter.value,
    )
    .filter((e) => {
      if (words.length === 0) return true;
      const text = [e.name, e.driverName, e.deviceLabel, refOf(e), e.id, zoneName(e.zone)]
        .join(' ')
        .toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .sort(
      (a, b) =>
        a.deviceLabel.localeCompare(b.deviceLabel) ||
        a.key.localeCompare(b.key, undefined, { numeric: true }),
    );
});

const named = computed(() => entities.value.filter((e) => e.name).length);

// --- editing one entity -----------------------------------------------------------------------

/** Errors by entity id. */
const rowErrors = ref<Record<string, string>>({});
const saving = ref<Record<string, boolean>>({});

async function setLabel(entity: EntityListing, patch: { name?: string; zone?: string }) {
  const name = patch.name?.trim();
  if (name !== undefined && name === (entity.name ?? '')) return;
  if (patch.zone !== undefined && patch.zone === (entity.zone ?? '')) return;
  saving.value = { ...saving.value, [entity.id]: true };
  const { [entity.id]: _cleared, ...others } = rowErrors.value;
  rowErrors.value = others;
  try {
    await api.setEntityLabel(entity.id, {
      ...(name !== undefined ? { name: name || null } : {}),
      ...(patch.zone !== undefined ? { zone: patch.zone || null } : {}),
    });
    if (name) entity.name = name;
    else if (name !== undefined) delete entity.name;
    if (patch.zone) entity.zone = patch.zone;
    else if (patch.zone !== undefined) delete entity.zone;
    // A cleared name and zone on an entity no device reports leaves nothing to show.
    if (!entity.reported && !entity.name && !entity.zone) await load();
  } catch (error) {
    rowErrors.value = {
      ...rowErrors.value,
      [entity.id]: error instanceof Error ? error.message : String(error),
    };
  } finally {
    saving.value = { ...saving.value, [entity.id]: false };
  }
}

function onNameChange(entity: EntityListing, event: Event) {
  void setLabel(entity, { name: (event.target as HTMLInputElement).value });
}

function onNameKey(event: KeyboardEvent, entity: EntityListing) {
  const input = event.target as HTMLInputElement;
  if (event.key === 'Enter') input.blur();
  if (event.key === 'Escape') {
    input.value = entity.name ?? '';
    input.blur();
  }
}

// --- zones ------------------------------------------------------------------------------------

const newZone = ref('');
const zoneError = ref<string>();

async function zoneCall(work: () => Promise<unknown>) {
  zoneError.value = undefined;
  try {
    await work();
    await load();
    return true;
  } catch (error) {
    zoneError.value = error instanceof Error ? error.message : String(error);
    return false;
  }
}

async function addZone() {
  const name = newZone.value.trim();
  if (!name) return;
  if (await zoneCall(() => api.createZone(name))) newZone.value = '';
}

function renameZone(zone: Zone, event: Event) {
  const input = event.target as HTMLInputElement;
  const name = input.value.trim();
  if (name === zone.name) return;
  if (!name) {
    input.value = zone.name;
    return;
  }
  void zoneCall(() => api.renameZone(zone.id, name)).then((ok) => {
    if (!ok) input.value = zone.name;
  });
}

function moveZone(index: number, by: -1 | 1) {
  const ids = zones.value.map((z) => z.id);
  const [moved] = ids.splice(index, 1);
  ids.splice(index + by, 0, moved!);
  void zoneCall(() => api.orderZones(ids));
}

const countIn = (zone: Zone) => entities.value.filter((e) => e.zone === zone.id).length;

async function removeZone(zone: Zone) {
  const count = countIn(zone);
  const what = count === 1 ? '1 entity is' : `${count} entities are`;
  if (count > 0 && !window.confirm(`Remove “${zone.name}”? ${what} then in no zone.`)) return;
  if (zoneFilter.value === zone.id) zoneFilter.value = '';
  await zoneCall(() => api.removeZone(zone.id));
}

const buttonClass = 'h-11 rounded-lg px-4 font-semibold';
const inputClass =
  'h-11 rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent';
</script>

<template>
  <main class="mx-auto flex max-w-6xl flex-col gap-6 p-6">
    <header>
      <h1 class="text-2xl font-semibold">Entities</h1>
      <p class="text-sm text-ink-400">
        A friendly name replaces the device’s own on every panel, unless a widget has its own label.
        Rooms and zones group entities in pickers.
      </p>
    </header>

    <p v-if="loadError" class="text-live">{{ loadError }}</p>

    <div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <section class="flex min-w-0 flex-col gap-3">
        <div class="flex flex-wrap gap-2">
          <input
            v-model="search"
            type="search"
            placeholder="Search names, devices and ids"
            aria-label="Search"
            :class="[inputClass, 'min-w-48 flex-1']"
          />
          <select v-model="deviceFilter" aria-label="Device" :class="inputClass">
            <option value="">All devices</option>
            <option v-for="d in devices" :key="d.id" :value="d.id">{{ d.label }}</option>
          </select>
          <select v-model="zoneFilter" aria-label="Room or zone" :class="inputClass">
            <option value="">All rooms and zones</option>
            <option value="none">No room or zone</option>
            <option v-for="z in zones" :key="z.id" :value="z.id">{{ z.name }}</option>
          </select>
        </div>
        <p class="text-sm text-ink-400">
          {{ shown.length }} of {{ entities.length }} entities · {{ named }} with a friendly name
        </p>

        <div class="overflow-x-auto rounded-xl border border-ink-700 bg-ink-850">
          <table class="w-full table-fixed text-left text-sm">
            <thead class="border-b border-ink-700 text-ink-400">
              <tr>
                <th class="w-[38%] px-4 py-3 font-medium">Entity</th>
                <th class="px-4 py-3 font-medium">Friendly name</th>
                <th class="w-44 px-4 py-3 font-medium">Room or zone</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-ink-700">
              <tr v-if="loaded && shown.length === 0">
                <td colspan="3" class="p-6 text-center text-ink-400">
                  {{ entities.length === 0 ? 'No entities yet.' : 'Nothing matches.' }}
                </td>
              </tr>
              <tr v-for="e in shown" :key="e.id" class="align-top">
                <td class="px-4 py-2.5 break-words">
                  <span class="block font-semibold">
                    {{ e.driverName ?? e.key }}
                    <span
                      v-if="!e.reported"
                      class="ml-1 rounded-full bg-ink-700 px-2 py-0.5 text-xs font-semibold text-ink-300"
                      title="Its device hasn’t reported it since the server started; the name is kept."
                    >
                      Not reported
                    </span>
                  </span>
                  <span class="block font-mono text-xs text-ink-400" :title="e.id">
                    {{ refOf(e) }}
                  </span>
                </td>
                <td class="px-4 py-2">
                  <input
                    :value="e.name ?? ''"
                    type="text"
                    maxlength="200"
                    :placeholder="e.driverName ?? ''"
                    :aria-label="`Friendly name for ${refOf(e)}`"
                    :class="[inputClass, 'w-full', saving[e.id] ? 'opacity-60' : '']"
                    @change="onNameChange(e, $event)"
                    @keydown="onNameKey($event, e)"
                  />
                  <p v-if="rowErrors[e.id]" class="mt-1 text-sm text-live" role="alert">
                    {{ rowErrors[e.id] }}
                  </p>
                </td>
                <td class="px-4 py-2">
                  <select
                    :value="e.zone ?? ''"
                    :aria-label="`Room or zone for ${refOf(e)}`"
                    :class="[inputClass, 'w-full']"
                    @change="setLabel(e, { zone: ($event.target as HTMLSelectElement).value })"
                  >
                    <option value="">None</option>
                    <option v-for="z in zones" :key="z.id" :value="z.id">{{ z.name }}</option>
                  </select>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <aside class="flex flex-col gap-3 rounded-xl border border-ink-700 bg-ink-850 p-4">
        <h2 class="font-semibold">Rooms and zones</h2>
        <p v-if="zones.length === 0" class="text-sm text-ink-400">
          None yet: add one, such as Stage, Booth or Lobby.
        </p>
        <ul class="flex flex-col gap-2">
          <li v-for="(zone, index) in zones" :key="zone.id" class="flex items-center gap-1">
            <input
              :value="zone.name"
              type="text"
              maxlength="200"
              :aria-label="`Name of ${zone.name}`"
              :class="[inputClass, 'h-10 min-w-0 flex-1']"
              @change="renameZone(zone, $event)"
              @keydown.enter="($event.target as HTMLInputElement).blur()"
            />
            <button
              type="button"
              class="h-10 w-8 rounded-lg text-ink-300 hover:bg-ink-700 disabled:opacity-30"
              :disabled="index === 0"
              :aria-label="`Move ${zone.name} up`"
              @click="moveZone(index, -1)"
            >
              ↑
            </button>
            <button
              type="button"
              class="h-10 w-8 rounded-lg text-ink-300 hover:bg-ink-700 disabled:opacity-30"
              :disabled="index === zones.length - 1"
              :aria-label="`Move ${zone.name} down`"
              @click="moveZone(index, 1)"
            >
              ↓
            </button>
            <button
              type="button"
              class="h-10 w-8 rounded-lg text-ink-300 hover:bg-ink-700 hover:text-live"
              :aria-label="`Remove ${zone.name}`"
              @click="removeZone(zone)"
            >
              ✕
            </button>
          </li>
        </ul>
        <form class="flex gap-2" @submit.prevent="addZone">
          <input
            v-model="newZone"
            type="text"
            maxlength="200"
            placeholder="New room or zone"
            aria-label="New room or zone"
            :class="[inputClass, 'h-10 min-w-0 flex-1']"
          />
          <button
            type="submit"
            :class="[buttonClass, 'h-10 bg-accent text-ink-950 disabled:opacity-50']"
            :disabled="!newZone.trim()"
          >
            Add
          </button>
        </form>
        <p v-if="zoneError" class="text-sm text-live" role="alert">{{ zoneError }}</p>
      </aside>
    </div>
  </main>
</template>
