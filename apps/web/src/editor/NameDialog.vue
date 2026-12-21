<script setup lang="ts">
/**
 * Asks for a file name (a shared piece, a template, a theme): lowercase letters, digits, `-` and
 * `_`, and not one already taken.
 */
import { computed, ref, watch } from 'vue';
import AppDialog from '../components/ui/AppDialog.vue';

const props = defineProps<{
  title: string;
  description?: string | undefined;
  /** What the name becomes, shown under the box: `${name}` is replaced. */
  file: string;
  initial?: string | undefined;
  action?: string | undefined;
  taken?: ((name: string) => boolean) | undefined;
}>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ submit: [name: string] }>();

const name = ref('');
watch(
  open,
  (o) => {
    if (o) name.value = props.initial ?? '';
  },
  { immediate: true },
);

const problem = computed(() => {
  const n = name.value.trim();
  if (!n) return 'Give it a name.';
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(n))
    return 'Lowercase letters, digits, - and _ only, starting with a letter or digit.';
  if (props.taken?.(n)) return `${props.file.replace('${name}', n)} already exists.`;
  return undefined;
});

function submit() {
  if (problem.value) return;
  emit('submit', name.value.trim());
  open.value = false;
}
</script>

<template>
  <AppDialog v-model:open="open" :title="title" :description="description">
    <form class="space-y-2" @submit.prevent="submit">
      <input v-model="name" class="ed-input" autofocus spellcheck="false" aria-label="Name" />
      <p v-if="name && problem" class="text-xs text-live">{{ problem }}</p>
      <p v-else class="ed-hint font-mono">{{ file.replace('${name}', name.trim() || '…') }}</p>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="ed-btn" @click="open = false">Cancel</button>
        <button type="submit" class="ed-btn primary" :disabled="!!problem">
          {{ action ?? 'Create' }}
        </button>
      </div>
    </form>
  </AppDialog>
</template>
