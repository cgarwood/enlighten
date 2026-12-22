<script setup lang="ts">
/**
 * Renders a driver's config fields (Companion-style) as a form. Secret fields are never filled
 * in from the server: they show whether a value is set, and are only sent when typed in.
 */
import type { ConfigField, DeviceConfig } from '@enlighten/core';
import FeedbacksField from './FeedbacksField.vue';

defineProps<{
  fields: ConfigField[];
  errors: Record<string, string>;
  secretsSet: string[];
  /** The device's, if there is one yet. */
  deviceId?: string | undefined;
}>();
const config = defineModel<DeviceConfig>('config', { required: true });
const secrets = defineModel<Record<string, string>>('secrets', { required: true });

const span = (field: ConfigField) =>
  `span ${Math.min(12, Math.max(1, field.width ?? 12))} / span ${Math.min(12, Math.max(1, field.width ?? 12))}`;
const inputClass =
  'h-11 w-full rounded-lg border border-ink-600 bg-ink-900 px-3 text-ink-100 outline-none focus:border-accent';
</script>

<template>
  <div class="grid grid-cols-12 gap-4">
    <div
      v-for="field in fields.filter((f) => !f.hidden)"
      :key="field.id"
      :style="{ gridColumn: span(field) }"
    >
      <p v-if="field.type === 'static-text'" class="text-sm text-ink-300">
        <span class="font-semibold text-ink-100">{{ field.label }}.</span> {{ field.value }}
      </p>

      <label v-else-if="field.type === 'checkbox'" class="flex min-h-11 items-center gap-3">
        <input
          v-model="config[field.id]"
          type="checkbox"
          class="h-5 w-5 accent-[var(--color-accent)]"
        />
        <span>{{ field.label }}</span>
      </label>

      <FeedbacksField
        v-else-if="field.type === 'textinput' && field.editor === 'module-feedbacks'"
        :label="field.label"
        :description="field.description"
        :device-id="deviceId"
        :model-value="String(config[field.id] ?? '')"
        @update:model-value="config[field.id] = $event"
      />

      <label v-else class="flex flex-col gap-1.5">
        <span class="text-sm text-ink-300" :title="field.tooltip">{{ field.label }}</span>
        <input
          v-if="field.type === 'textinput'"
          v-model="config[field.id]"
          type="text"
          :class="inputClass"
          autocomplete="off"
          spellcheck="false"
        />
        <input
          v-else-if="field.type === 'secret-text'"
          v-model="secrets[field.id]"
          type="password"
          :class="inputClass"
          autocomplete="new-password"
          :placeholder="secretsSet.includes(field.id) ? 'Set (type to replace)' : ''"
        />
        <input
          v-else-if="field.type === 'number'"
          v-model.number="config[field.id]"
          type="number"
          :min="field.min"
          :max="field.max"
          :step="field.step ?? 1"
          :class="inputClass"
        />
        <select
          v-else-if="field.type === 'dropdown'"
          v-model="config[field.id]"
          :class="inputClass"
        >
          <option v-for="choice in field.choices" :key="choice.id" :value="choice.id">
            {{ choice.label }}
          </option>
        </select>
        <span v-if="field.description" class="text-xs text-ink-400">{{ field.description }}</span>
      </label>
      <p v-if="errors[field.id]" class="mt-1 text-sm text-live">
        {{ field.label }} {{ errors[field.id] }}
      </p>
    </div>
  </div>
</template>
