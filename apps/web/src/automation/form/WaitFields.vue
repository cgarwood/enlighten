<script setup lang="ts">
/**
 * How long a wait waits, and what happens when it times out: go on, stop the run, or resend the
 * step before it (or from an earlier one) and wait again.
 */
import { computed } from 'vue';
import { DEFAULT_RETRIES } from '@enlighten/core/automation';
import PlainField from './fields/PlainField.vue';
import SegField from './fields/SegField.vue';
import FormField from './FormField.vue';
import { retryTargets, stepTitle, type Obj, type Path, type Problem } from './model.ts';

const props = defineProps<{
  step: Obj;
  path: Path;
  problems: Problem[];
  siblings: unknown[];
  index: number;
  topLevel: boolean;
}>();
const emit = defineEmits<{ update: [value: Obj] }>();

function patch(changes: Obj) {
  const next: Obj = { ...props.step, ...changes };
  for (const [k, v] of Object.entries(changes)) if (v === undefined || v === '') delete next[k];
  emit('update', next);
}

const onTimeout = computed(() => props.step.on_timeout as string | undefined);
function setOnTimeout(value: unknown) {
  patch({
    on_timeout: value,
    // What the other choices can't take.
    ...(value !== 'retry' ? { retries: undefined, retry_from: undefined } : {}),
    ...(value === 'continue' || value === 'abort' ? { continue_on_timeout: undefined } : {}),
  });
}
const targets = computed(() => retryTargets(props.siblings, props.index, props.topLevel));
const before = computed(() => {
  for (let i = props.index - 1; i >= 0; i--) {
    const s = props.siblings[i] as Obj | undefined;
    if (s && s.enabled !== false) return stepTitle(s);
  }
  return undefined;
});
</script>

<template>
  <div class="af-wait space-y-3">
    <FormField
      label="Give up after"
      name="timeout"
      :at="path"
      :problems="problems"
      hint="Empty: wait as long as it takes."
    >
      <PlainField
        kind="duration"
        :model-value="step.timeout"
        @update:model-value="patch({ timeout: $event })"
      />
    </FormField>
    <FormField
      v-if="step.timeout !== undefined || onTimeout !== undefined"
      label="Then"
      name="on_timeout"
      :at="path"
      :problems="problems"
    >
      <SegField
        :model-value="onTimeout"
        unset="Default"
        :options="[
          ['continue', 'Go on'],
          ['abort', 'Stop the run'],
          ['retry', 'Retry'],
        ]"
        @update:model-value="setOnTimeout"
      />
    </FormField>
    <FormField
      v-if="onTimeout === undefined && step.timeout !== undefined"
      label="Default"
      name="continue_on_timeout"
      :at="path"
      :problems="problems"
    >
      <SegField
        :model-value="step.continue_on_timeout === false ? false : undefined"
        unset="Go on"
        :options="[[false, 'Stop the run']]"
        @update:model-value="patch({ continue_on_timeout: $event })"
      />
    </FormField>
    <template v-if="onTimeout === 'retry'">
      <div class="af-grid">
        <FormField label="Retries" name="retries" :at="path" :problems="problems">
          <PlainField
            kind="number"
            :model-value="step.retries"
            :placeholder="String(DEFAULT_RETRIES)"
            @update:model-value="patch({ retries: $event })"
          />
        </FormField>
        <FormField label="Resend from" name="retry_from" :at="path" :problems="problems">
          <select
            class="ed-input"
            aria-label="Resend from"
            :value="step.retry_from ?? ''"
            @change="patch({ retry_from: ($event.target as HTMLSelectElement).value || undefined })"
          >
            <option value="">The step before{{ before ? ` (${before})` : '' }}</option>
            <option
              v-if="typeof step.retry_from === 'string' && !targets.includes(step.retry_from)"
              :value="step.retry_from"
            >
              {{ step.retry_from }} (not an earlier step)
            </option>
            <option v-for="t in targets" :key="t" :value="t">{{ t }}</option>
          </select>
        </FormField>
      </div>
      <FormField
        label="When the retries run out"
        name="continue_on_timeout"
        :at="path"
        :problems="problems"
      >
        <SegField
          :model-value="step.continue_on_timeout === true ? true : undefined"
          unset="Stop the run"
          :options="[[true, 'Go on']]"
          @update:model-value="patch({ continue_on_timeout: $event })"
        />
      </FormField>
    </template>
  </div>
</template>
