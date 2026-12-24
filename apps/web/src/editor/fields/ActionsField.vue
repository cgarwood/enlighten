<script setup lang="ts">
/**
 * What a tap does: a list of actions run in order. A `call` names an entity and one of its
 * capabilities' actions (`mute.set`), with that action's parameters as a form.
 */
import { computed } from 'vue';
import { CAPABILITIES, type CapabilityType } from '@enlighten/core';
import { refResolver } from '@enlighten/core/dashboard';
import { useRooms } from '../../lib/rooms.ts';
import { useEditor } from '../context.ts';
import { shapeOf } from '../fields.ts';
import EntityField from './EntityField.vue';
import ModuleActionField from './ModuleActionField.vue';
import SchemaForm from './SchemaForm.vue';

const props = defineProps<{ modelValue: unknown; defaultEntity?: string | undefined }>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();
const editor = useEditor();
const rooms = useRooms();

type Action = Record<string, unknown>;
const list = computed<Action[]>(() =>
  props.modelValue === undefined
    ? []
    : ((Array.isArray(props.modelValue) ? props.modelValue : [props.modelValue]) as Action[]),
);
function save(next: Action[]) {
  emit('update:modelValue', next.length === 0 ? undefined : next.length === 1 ? next[0] : next);
}
function set(index: number, action: Action) {
  const next = [...list.value];
  next[index] = Object.fromEntries(
    Object.entries(action).filter(([, v]) => v !== undefined && v !== ''),
  );
  save(next);
}
const remove = (index: number) => save(list.value.filter((_, i) => i !== index));
const add = () => save([...list.value, { action: 'call', call: '' }]);
function move(index: number, delta: number) {
  const next = [...list.value];
  const [item] = next.splice(index, 1);
  next.splice(Math.max(0, Math.min(next.length, index + delta)), 0, item!);
  save(next);
}

const pages = computed(
  () => editor.dashboard.value?.pages.map((p) => ({ id: p.id, title: p.title })) ?? [],
);
const topics = computed(() => editor.workspace.value?.help ?? []);

/** The entity an action names, or else the widget's. */
function entityOf(action: Action) {
  const ref = (action.entity as string | undefined) ?? props.defaultEntity;
  const refs = editor.dashboard.value?.refs;
  const id = ref && refs ? refResolver(refs)(ref) : undefined;
  return editor.entities.value.find((e) => e.id === id);
}
/** `capability.action` choices for the entity an action names. */
function calls(action: Action): string[] {
  const entity = entityOf(action);
  const caps = (entity?.capabilities ?? Object.keys(CAPABILITIES)) as CapabilityType[];
  return caps.flatMap((cap) =>
    Object.keys((CAPABILITIES[cap]?.actions ?? {}) as Record<string, unknown>).map(
      (name) => `${cap}.${name}`,
    ),
  );
}
function paramsShape(call: unknown) {
  if (typeof call !== 'string' || !call.includes('.')) return undefined;
  const [cap, name] = call.split('.') as [CapabilityType, string];
  const schema = (CAPABILITIES[cap]?.actions as Record<string, unknown> | undefined)?.[name];
  return schema ? shapeOf(schema as never) : undefined;
}
</script>

<template>
  <div class="space-y-2">
    <div v-for="(action, i) in list" :key="i" class="ed-card space-y-2">
      <div class="flex items-center gap-1">
        <select
          class="ed-input flex-1"
          :value="action.action"
          @change="set(i, { action: ($event.target as HTMLSelectElement).value })"
        >
          <option value="call">Send a command</option>
          <option value="navigate">Go to a page</option>
          <option value="standby">Show standby</option>
          <option value="lock">Lock the panel</option>
          <option value="help">Open help</option>
          <option value="overview">Open the building overview</option>
          <option value="none">Do nothing</option>
        </select>
        <button
          v-if="list.length > 1"
          type="button"
          class="ed-btn small"
          title="Earlier"
          @click="move(i, -1)"
        >
          ↑
        </button>
        <button
          v-if="list.length > 1"
          type="button"
          class="ed-btn small"
          title="Later"
          @click="move(i, 1)"
        >
          ↓
        </button>
        <button type="button" class="ed-btn small" title="Remove" @click="remove(i)">×</button>
      </div>
      <template v-if="action.action === 'call'">
        <EntityField
          :model-value="action.entity"
          :placeholder="defaultEntity ? `the widget's entity (${defaultEntity})` : 'entity'"
          @update:model-value="set(i, { ...action, entity: $event })"
        />
        <select
          class="ed-input mono"
          :value="action.call"
          @change="
            set(i, {
              ...action,
              call: ($event.target as HTMLSelectElement).value,
              params: undefined,
            })
          "
        >
          <option value="" disabled>choose a command</option>
          <option v-for="c in calls(action)" :key="c" :value="c">{{ c }}</option>
          <option
            v-if="action.call && !calls(action).includes(String(action.call))"
            :value="action.call"
          >
            {{ action.call }}
          </option>
        </select>
        <ModuleActionField
          v-if="action.call === 'module.run'"
          :entity-id="entityOf(action)?.id"
          :model-value="(action.params as Record<string, never>) ?? {}"
          @update:model-value="set(i, { ...action, params: $event })"
        />
        <SchemaForm
          v-else-if="paramsShape(action.call) && Object.keys(paramsShape(action.call)!).length"
          :shape="paramsShape(action.call)!"
          :value="(action.params as Record<string, unknown>) ?? {}"
          compact
          @set="
            (key, value) =>
              set(i, { ...action, params: { ...(action.params as object), [key]: value } })
          "
        />
      </template>
      <select
        v-else-if="action.action === 'navigate'"
        class="ed-input"
        :value="action.page"
        @change="set(i, { ...action, page: ($event.target as HTMLSelectElement).value })"
      >
        <option v-for="p in pages" :key="p.id" :value="p.id">{{ p.title }}</option>
      </select>
      <select
        v-else-if="action.action === 'help'"
        class="ed-input"
        :value="action.topic ?? ''"
        @change="
          set(i, { ...action, topic: ($event.target as HTMLSelectElement).value || undefined })
        "
      >
        <option value="">The page's own topic</option>
        <option v-for="t in topics" :key="t.id" :value="t.id">{{ t.title }} ({{ t.id }})</option>
      </select>
      <select
        v-else-if="action.action === 'overview'"
        class="ed-input"
        :value="action.room ?? ''"
        @change="
          set(i, { ...action, room: ($event.target as HTMLSelectElement).value || undefined })
        "
      >
        <option value="">Every room</option>
        <option v-for="r in rooms.list" :key="r.id" :value="r.id">{{ r.name }} ({{ r.id }})</option>
      </select>
    </div>
    <button type="button" class="ed-btn small" @click="add">Add action</button>
  </div>
</template>
