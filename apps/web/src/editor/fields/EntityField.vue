<script setup lang="ts">
/**
 * An entity reference: an alias, `device/key` or a full id, with suggestions from the aliases
 * and every entity the server knows, and what the reference resolves to underneath.
 */
import { computed, useId } from 'vue';
import { slugify } from '@enlighten/core';
import { resolveRef } from '@enlighten/core/dashboard';
import type { EntityInfo } from '../api.ts';
import { useEditor } from '../context.ts';

const props = defineProps<{
  modelValue: unknown;
  /** Only suggest entities with one of these capabilities. */
  capabilities?: string[] | undefined;
  placeholder?: string | undefined;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string | undefined] }>();
const editor = useEditor();
const listId = useId();

const refs = computed(() => editor.dashboard.value?.refs);

/** Where an entity is, `Room › Zone`, or empty. */
const placeOf = (entity: EntityInfo) =>
  [entity.room?.name, entity.zone?.name].filter(Boolean).join(' › ');

/**
 * How an entity reads in the suggestions: its room and zone first, so they sort into groups,
 * then the name panels show and where it comes from. Browsers match what is typed against this
 * text too, so friendly names, rooms, zones and driver names can all be searched.
 */
function describe(entity: EntityInfo): string {
  const source = [entity.deviceLabel, entity.driverName].filter(Boolean).join(' · ');
  const place = placeOf(entity);
  return `${place ? `${place} › ` : ''}${entity.name} (${source})`;
}

/**
 * Room by room, zone by zone, in the admin's order (the server lists them so; no room last),
 * then by name.
 */
const sorted = computed(() => {
  const order = new Map<string, number>();
  for (const e of editor.entities.value) {
    const place = placeOf(e);
    if (place && !order.has(place)) order.set(place, order.size);
  }
  const rank = (e: EntityInfo) => {
    const place = placeOf(e);
    return place ? order.get(place)! : order.size;
  };
  return [...editor.entities.value].sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name),
  );
});

const suggestions = computed(() => {
  const out: { value: string; label: string }[] = [];
  const byId = new Map(editor.entities.value.map((e) => [e.id, e]));
  const fits = (id: string | undefined) => {
    if (!props.capabilities?.length || !id) return true;
    const entity = byId.get(id);
    return !entity || entity.capabilities.some((c) => props.capabilities!.includes(c));
  };
  const aliases = refs.value?.aliases ?? {};
  for (const [alias, target] of Object.entries(aliases)) {
    const r = refs.value ? resolveRef(alias, refs.value) : undefined;
    const id = r?.ok ? r.id : undefined;
    if (!fits(id)) continue;
    const entity = id ? byId.get(id) : undefined;
    out.push({ value: alias, label: entity ? describe(entity) : target });
  }
  for (const entity of sorted.value) {
    if (!fits(entity.id)) continue;
    out.push({ value: `${slugify(entity.deviceLabel)}/${entity.key}`, label: describe(entity) });
  }
  return out;
});

const status = computed(() => {
  const text = typeof props.modelValue === 'string' ? props.modelValue : '';
  if (!text || !refs.value) return undefined;
  if (text.includes('{{')) return { ok: true, text: 'Expression' };
  const r = resolveRef(text, refs.value);
  if (!r.ok) return { ok: false, text: r.error };
  const entity = editor.entities.value.find((e) => e.id === r.id);
  return entity
    ? {
        ok: true,
        text: `${describe(entity)}: ${entity.capabilities.join(', ')}`,
      }
    : { ok: false, text: `${r.id}: no such entity right now` };
});
</script>

<template>
  <div>
    <input
      class="ed-input mono"
      :list="listId"
      :value="typeof modelValue === 'string' ? modelValue : ''"
      :placeholder="placeholder ?? 'alias or device/key'"
      @change="
        emit('update:modelValue', ($event.target as HTMLInputElement).value.trim() || undefined)
      "
    />
    <datalist :id="listId">
      <option v-for="s in suggestions" :key="s.value" :value="s.value">{{ s.label }}</option>
    </datalist>
    <p v-if="status" :class="status.ok ? 'ed-hint' : 'ed-error'">{{ status.text }}</p>
  </div>
</template>
