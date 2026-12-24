<script setup lang="ts">
/**
 * The form for a whole automation or script file: one routine, or each of a file's list of them.
 * Every change replaces the value; the page writes it back as YAML into the draft.
 */
import { computed } from 'vue';
import { useForm } from './context.ts';
import RoutineForm from './RoutineForm.vue';
import { isObj, type Obj } from './model.ts';

const props = defineProps<{ value: unknown }>();
const emit = defineEmits<{ update: [value: unknown] }>();
const form = useForm();

const list = computed(() => (Array.isArray(props.value) ? props.value : undefined));
function setItem(i: number, item: Obj) {
  const next = [...list.value!];
  next[i] = item;
  emit('update', next);
}
function removeItem(i: number) {
  if (confirm('Delete this one from the file?'))
    emit(
      'update',
      list.value!.filter((_, j) => j !== i),
    );
}
function addItem() {
  const ids = new Set(list.value!.map((x) => (isObj(x) ? x.id : undefined)));
  let n = list.value!.length + 1;
  while (ids.has(`${form.kind}_${n}`)) n++;
  const fresh: Obj =
    form.kind === 'automation'
      ? { id: `${form.kind}_${n}`, alias: `New automation`, triggers: [], actions: [] }
      : { id: `${form.kind}_${n}`, alias: `New script`, sequence: [] };
  emit('update', [...list.value!, fresh]);
}
const fold = (open: boolean) => (form.fold.value = { open, n: form.fold.value.n + 1 });
</script>

<template>
  <div class="af-form space-y-4">
    <div class="flex flex-wrap justify-end gap-2">
      <button type="button" class="ed-btn small" @click="fold(false)">Fold all</button>
      <button type="button" class="ed-btn small" @click="fold(true)">Unfold all</button>
    </div>
    <template v-if="list">
      <details v-for="(item, i) in list" :key="i" class="af-routine" open>
        <summary>
          <span class="font-semibold">{{
            (isObj(item) && (item.alias || item.id)) || `Item ${i + 1}`
          }}</span>
          <span v-if="isObj(item) && item.id" class="ml-2 font-mono text-xs text-ink-400">{{
            item.id
          }}</span>
          <button type="button" class="ed-btn small danger ml-auto" @click.prevent="removeItem(i)">
            Delete
          </button>
        </summary>
        <RoutineForm :value="item" :path="[i]" in-list @update="setItem(i, $event)" />
      </details>
      <button type="button" class="ed-btn" @click="addItem">
        + Another {{ form.kind }} in this file
      </button>
    </template>
    <RoutineForm v-else :value="value" :path="[]" @update="emit('update', $event)" />
  </div>
</template>
