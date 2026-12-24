<script setup lang="ts">
/**
 * A template (`{{ state('vip1') == 'on' }}`), checked as it is typed, with a picker that writes
 * `state('…')` for an entity where the cursor is.
 */
import { computed, ref } from 'vue';
import { checkTemplate, expressionRefs } from '@enlighten/core/dashboard';
import { useForm } from '../context.ts';

const props = defineProps<{
  modelValue: unknown;
  placeholder?: string | undefined;
  /** A whole template is needed (`{{ … }}`), not text with one inside. */
  whole?: boolean | undefined;
  label?: string | undefined;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string | undefined] }>();
const form = useForm();
const box = ref<HTMLTextAreaElement>();
const draft = ref<string>();

const text = computed(
  () => draft.value ?? (typeof props.modelValue === 'string' ? props.modelValue : ''),
);
const error = computed(() => {
  const t = text.value;
  if (!t) return undefined;
  if (props.whole && !t.includes('{{')) return 'Write it as an expression in {{ }}';
  return checkTemplate(t);
});
const unknown = computed(() => {
  const aliases = form.table.value.aliases;
  return expressionRefs(text.value).filter((r) => !Object.hasOwn(aliases, r) && !r.includes('/'));
});

function save() {
  const value = draft.value;
  draft.value = undefined;
  if (value !== undefined && value !== props.modelValue)
    emit('update:modelValue', value || undefined);
}

const refs = computed(() => {
  const seen = new Set<string>();
  return form.refs.value.filter((r) => !seen.has(r.id) && seen.add(r.id));
});
function insert(event: Event) {
  const select = event.target as HTMLSelectElement;
  const ref = select.value;
  select.value = '';
  if (!ref) return;
  const el = box.value;
  let current = text.value;
  const call = `state('${ref}')`;
  if (!current.includes('{{')) current = current ? `${current} {{ ${call} }}` : `{{ ${call} }}`;
  else {
    const at = el?.selectionStart ?? current.length;
    // Inside the braces, or else just before the last `}}`.
    const inside = current.lastIndexOf('{{', at) > current.lastIndexOf('}}', at - 1);
    const where = inside ? at : current.lastIndexOf('}}');
    current = `${current.slice(0, where).replace(/\s*$/, ' ')}${call} ${current.slice(where).replace(/^\s*/, '')}`;
  }
  emit('update:modelValue', current);
  draft.value = undefined;
}
</script>

<template>
  <div>
    <textarea
      ref="box"
      class="ed-input mono"
      :aria-label="label"
      rows="2"
      spellcheck="false"
      :value="text"
      :placeholder="placeholder ?? `{{ state('vip1') == 'on' }}`"
      @input="draft = ($event.target as HTMLTextAreaElement).value"
      @change="save"
      @blur="save"
    />
    <div class="mt-1 flex flex-wrap items-center gap-2">
      <select class="ed-input af-insert" aria-label="Insert an entity's state" @change="insert">
        <option value="">Insert entity…</option>
        <option v-for="r in refs" :key="r.id" :value="r.ref">{{ r.ref }} · {{ r.name }}</option>
      </select>
      <span class="ed-hint">state('…'), trigger.value, and/or/not, == != &lt; &gt;</span>
    </div>
    <p v-if="error" class="ed-error">{{ error }}</p>
    <p v-else-if="unknown.length" class="af-warn">No entity named {{ unknown.join(', ') }}</p>
  </div>
</template>
