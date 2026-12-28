<script setup lang="ts">
/** A labelled text input with an optional hint and error message. */
import { useId } from 'vue';

defineProps<{
  label: string;
  type?: 'text' | 'password';
  autocomplete?: string;
  placeholder?: string;
  hint?: string | undefined;
  error?: string | undefined;
  required?: boolean;
  autofocus?: boolean;
  /** Large monospace text, for codes read off another screen. */
  code?: boolean;
  /** A PIN of 4 to 8 digits. */
  pin?: boolean;
}>();
const model = defineModel<string>({ required: true });
const id = useId();
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <label :for="id" class="text-sm text-ink-300">{{ label }}</label>
    <input
      :id="id"
      v-model="model"
      :type="type ?? 'text'"
      :autocomplete="autocomplete"
      :placeholder="placeholder"
      :required="required"
      :autofocus="autofocus"
      :aria-invalid="error ? true : undefined"
      :aria-describedby="error || hint ? `${id}-note` : undefined"
      :autocapitalize="code ? 'characters' : undefined"
      :spellcheck="code ? false : undefined"
      :inputmode="pin ? 'numeric' : undefined"
      :pattern="pin ? '[0-9]{4,8}' : undefined"
      :maxlength="pin ? 8 : undefined"
      :title="pin ? '4 to 8 digits' : undefined"
      class="h-11 rounded-lg border bg-ink-900 px-3 outline-none focus:border-accent"
      :class="[
        error ? 'border-live' : 'border-ink-600',
        code ? 'font-mono text-lg uppercase tracking-widest' : '',
      ]"
    />
    <p v-if="error" :id="`${id}-note`" class="text-sm text-live">{{ error }}</p>
    <p v-else-if="hint" :id="`${id}-note`" class="text-sm text-ink-400">{{ hint }}</p>
  </div>
</template>
