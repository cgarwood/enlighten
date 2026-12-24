<script setup lang="ts">
/**
 * Friendly names of entities, and rooms or zones that differ from their device's: panels show
 * "Pastor mic" instead of "Input 3", and pickers group entities by room. Names are kept while a
 * device is offline. Rooms and zones themselves are made under Admin › Rooms.
 */
import type { EntityListing } from '@enlighten/core';
import { slugify } from '@enlighten/core';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import RoomZoneSelect from '../components/admin/RoomZoneSelect.vue';
import { api } from '../lib/api.ts';
import { live } from '../lib/live.ts';
import { roomName, useRooms, zoneName as zoneNameIn } from '../lib/rooms.ts';

const route = useRoute();
const router = useRouter();
const rooms = useRooms();

const entities = ref<EntityListing[]>([]);
const loadError = ref<string>();
const loaded = ref(false);

async function load() {
  try {
    const result = await api.entities();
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
/** `room:<id>`, `zone:<id>`, 'none' for entities in no room, or '' for all. */
const placeFilter = ref('');

const devices = computed(() => {
  const byId = new Map(entities.value.map((e) => [e.deviceId, e.deviceLabel]));
  return [...byId]
    .map(([id, label]) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
});

/** Where an entity is: its own room and zone, else its device's. */
const placeOf = (e: EntityListing) =>
  e.room ? { room: e.room, zone: e.zone } : { room: e.deviceRoom, zone: e.deviceZone };
const placeText = (place: { room?: string | undefined; zone?: string | undefined }) =>
  [roomName(rooms.list, place.room), zoneNameIn(rooms.list, place.zone)]
    .filter(Boolean)
    .join(' › ');
/** What the picker says for an entity that follows its device. */
const inherited = (e: EntityListing) =>
  e.deviceRoom
    ? `As its device (${placeText({ room: e.deviceRoom, zone: e.deviceZone })})`
    : 'As its device (no room)';

/** `device/key`, as dashboards and automations refer to it. */
const refOf = (e: EntityListing) => `${slugify(e.deviceLabel)}/${e.key}`;

const shown = computed(() => {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  return entities.value
    .filter((e) => !deviceFilter.value || e.deviceId === deviceFilter.value)
    .filter((e) => {
      const place = placeOf(e);
      const filter = placeFilter.value;
      if (!filter) return true;
      if (filter === 'none') return !place.room;
      return filter.startsWith('zone:')
        ? place.zone === filter.slice(5)
        : place.room === filter.slice(5);
    })
    .filter((e) => {
      if (words.length === 0) return true;
      const text = [e.name, e.driverName, e.deviceLabel, refOf(e), e.id, placeText(placeOf(e))]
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

async function setLabel(
  entity: EntityListing,
  patch: { name?: string; room?: string | null; zone?: string | null },
) {
  const name = patch.name?.trim();
  if (name !== undefined && name === (entity.name ?? '')) return;
  saving.value = { ...saving.value, [entity.id]: true };
  const { [entity.id]: _cleared, ...others } = rowErrors.value;
  rowErrors.value = others;
  try {
    await api.setEntityLabel(entity.id, {
      ...(name !== undefined ? { name: name || null } : {}),
      ...(patch.room !== undefined ? { room: patch.room } : {}),
      ...(patch.zone !== undefined ? { zone: patch.zone } : {}),
    });
    if (name) entity.name = name;
    else if (name !== undefined) delete entity.name;
    if (patch.room !== undefined) {
      if (patch.room) entity.room = patch.room;
      else delete entity.room;
      if (patch.zone) entity.zone = patch.zone;
      else delete entity.zone;
    }
    // A cleared name and room on an entity no device reports leaves nothing to show.
    if (!entity.reported && !entity.name && !entity.room) await load();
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

const inputClass =
  'h-11 rounded-lg border border-ink-600 bg-ink-900 px-3 outline-none focus:border-accent';
</script>

<template>
  <main class="mx-auto flex max-w-6xl flex-col gap-6 p-6">
    <header>
      <h1 class="text-2xl font-semibold">Entities</h1>
      <p class="text-sm text-ink-400">
        A friendly name replaces the device’s own on every panel, unless a widget has its own label.
        An entity is in its device’s room unless you put it somewhere else here; make rooms and
        zones under <RouterLink to="/admin/rooms" class="text-accent">Rooms</RouterLink>.
      </p>
    </header>

    <p v-if="loadError" class="text-live">{{ loadError }}</p>

    <div class="grid items-start gap-6">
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
          <select v-model="placeFilter" aria-label="Room or zone" :class="inputClass">
            <option value="">All rooms</option>
            <option value="none">In no room</option>
            <optgroup v-for="r in rooms.list" :key="r.id" :label="r.name">
              <option :value="`room:${r.id}`">{{ r.name }}</option>
              <option v-for="z in r.zones" :key="z.id" :value="`zone:${z.id}`">
                {{ r.name }} › {{ z.name }}
              </option>
            </optgroup>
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
                <th class="w-60 px-4 py-3 font-medium">Room or zone</th>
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
                  <RoomZoneSelect
                    :rooms="rooms.list"
                    :room="e.room"
                    :zone="e.zone"
                    :none="inherited(e)"
                    :label="`Room or zone for ${refOf(e)}`"
                    class="w-full"
                    @change="setLabel(e, $event)"
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  </main>
</template>
