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

/**
 * How an entity reads in the suggestions: its zone first, so they sort into groups, then the
 * name panels show and where it comes from. Browsers match what is typed against this text too,
 * so friendly names, zones and driver names can all be searched.
 */
function describe(entity: EntityInfo): string {
  const source = [entity.deviceLabel, entity.driverName].filter(Boolean).join(' · ');
  return `${entity.zone ? `${entity.zone.name} › ` : ''}${entity.name} (${source})`;
}

/** By zone in the admin's order (the server lists them so; none last), then by name. */
const sorted = computed(() => {
  const order = new Map<string, number>();
  for (const e of editor.entities.value) {
    if (e.zone && !order.has(e.zone.id)) order.set(e.zone.id, order.size);
  }
  return [...editor.entities.value].sort(
    (a, b) =>
      (a.zone ? order.get(a.zone.id)! : order.size) -
        (b.zone ? order.get(b.zone.id)! : order.size) ||
      (a.zone?.name ?? '').localeCompare(b.zone?.name ?? '') ||
      a.name.localeCompare(b.name),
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
