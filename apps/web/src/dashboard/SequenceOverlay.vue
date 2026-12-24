<script setup lang="ts">
/** A preset's progress: each step with a spinner, tick or cross, and a way out. */
import { computed } from 'vue';
import DashIcon from './DashIcon.vue';
import type { Sequence } from './sequence.ts';

const props = defineProps<{ sequence: Sequence }>();
const emit = defineEmits<{ cancel: []; open: [] }>();

const heading = computed(() =>
  props.sequence.state === 'done'
    ? `Ready: ${props.sequence.title}`
    : `Starting: ${props.sequence.title}`,
);
const sub = computed(() => {
  if (props.sequence.state === 'failed') {
    return props.sequence.steps.some((s) => s.status === 'done')
      ? 'Some steps didn’t finish. The rest of the room is ready.'
      : (props.sequence.message ?? 'It didn’t start.');
  }
  return props.sequence.note ?? 'You can leave this screen; it keeps going.';
});

/** Under a step: that it is retrying, or why it didn't finish. */
function note(step: Sequence['steps'][number]): string | undefined {
  if (step.status === 'doing' && step.retry) {
    return `Trying again · retry ${step.retry.attempt} of ${step.retry.of}`;
  }
  return step.status === 'failed' ? step.message : undefined;
}
</script>

<template>
  <div
    class="screen boot"
    role="dialog"
    aria-modal="true"
    :style="sequence.color ? { '--c': sequence.color } : undefined"
  >
    <div class="glass">
      <h2>{{ heading }}</h2>
      <div class="sub">{{ sub }}</div>
      <div class="steps">
        <div v-for="(step, i) in sequence.steps" :key="i" class="step" :class="step.status">
          <span class="mark"><DashIcon :name="step.status === 'failed' ? 'x' : 'check'" /></span
          ><span class="what"
            >{{ step.title }}<small v-if="note(step)" class="why">{{ note(step) }}</small></span
          >
        </div>
      </div>
      <div class="row">
        <button type="button" class="btn ghost" @click="emit('cancel')">
          {{ sequence.state === 'running' ? 'Cancel' : 'Close' }}
        </button>
        <button type="button" class="btn open" @click="emit('open')">
          {{ sequence.openLabel }}
        </button>
      </div>
    </div>
  </div>
</template>
