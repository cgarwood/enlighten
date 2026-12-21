<script setup lang="ts">
/**
 * A template's parameters: each has a name (written as `${name}` in the template's widget), a
 * description, whether it is required, and a default.
 */
import { computed, ref } from 'vue';
import TextInput from './TextInput.vue';

type Param = { description?: string; required?: boolean; default?: unknown };
const props = defineProps<{ modelValue: unknown }>();
const emit = defineEmits<{ 'update:modelValue': [value: Record<string, Param> | undefined] }>();

const params = computed<Record<string, Param>>(() =>
  typeof props.modelValue === 'object' && props.modelValue !== null
    ? (props.modelValue as Record<string, Param>)
    : {},
);

function write(next: Record<string, Param>) {
  emit('update:modelValue', Object.keys(next).length ? next : undefined);
}
function setField(name: string, key: keyof Param, value: unknown) {
  const param: Param = { ...params.value[name] };
  if (value === undefined || value === '' || value === false) delete param[key];
  else (param as Record<string, unknown>)[key] = value;
  write({ ...params.value, [name]: param });
}
/** Renaming keeps the order. */
function rename(from: string, to: string) {
  if (!/^[A-Za-z_][\w-]*$/.test(to) || to === from || to in params.value) return;
  write(Object.fromEntries(Object.entries(params.value).map(([k, v]) => [k === from ? to : k, v])));
}
function remove(name: string) {
  const next = { ...params.value };
  delete next[name];
  write(next);
}
const adding = ref('');
function add() {
  const name = adding.value.trim();
  if (!/^[A-Za-z_][\w-]*$/.test(name) || name in params.value) return;
  write({ ...params.value, [name]: {} });
  adding.value = '';
}
</script>

<template>
  <div class="space-y-2">
    <div
      v-for="(param, name) in params"
      :key="name"
      class="space-y-1.5 rounded-lg border border-ink-700 p-2"
    >
      <div class="flex items-center gap-1.5">
        <input
          class="ed-input mono"
          :value="name"
          aria-label="Parameter name"
          @change="rename(String(name), ($event.target as HTMLInputElement).value.trim())"
        />
        <label class="flex shrink-0 items-center gap-1 text-xs text-ink-300">
          <input
            type="checkbox"
            :checked="param.required === true"
            @change="
              setField(String(name), 'required', ($event.target as HTMLInputElement).checked)
            "
          />
          Required
        </label>
        <button
          type="button"
          class="ed-btn small danger"
          :aria-label="`Remove ${name}`"
          @click="remove(String(name))"
        >
          ✕
        </button>
      </div>
      <TextInput
        :model-value="param.description"
        name="description"
        placeholder="Description"
        @update:model-value="setField(String(name), 'description', $event)"
      />
      <TextInput
        :model-value="param.default"
        name="default"
        placeholder="Default"
        @update:model-value="setField(String(name), 'default', $event)"
      />
    </div>
    <form class="flex gap-1.5" @submit.prevent="add">
      <input v-model="adding" class="ed-input mono" placeholder="new parameter name" />
      <button type="submit" class="ed-btn small" :disabled="!adding.trim()">Add</button>
    </form>
  </div>
</template>
