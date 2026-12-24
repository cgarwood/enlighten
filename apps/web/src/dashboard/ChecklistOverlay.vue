<script setup lang="ts">
/**
 * The progress of a script in which some steps are for a person: a list where the server ticks
 * off its own steps and someone ticks off theirs, each with a guide that shows how.
 */
import { computed, ref } from 'vue';
import { failureFor } from '../lib/live.ts';
import DashIcon from './DashIcon.vue';
import GuideOverlay from './GuideOverlay.vue';
import type { Sequence, SequenceStep } from './sequence.ts';

const props = defineProps<{ sequence: Sequence }>();
const emit = defineEmits<{ cancel: []; open: []; confirm: [step: number] }>();

const steps = computed(() => props.sequence.steps);
const required = computed(() => steps.value.filter((s) => !s.optional));
const finished = computed(() => required.value.filter((s) => s.status === 'done').length);
const running = computed(() => props.sequence.state === 'running');
const heading = computed(() =>
  // A preset names what it starts; a script on a button ("Room off") says it all itself.
  props.sequence.page ? `Starting: ${props.sequence.title}` : props.sequence.title,
);
const summary = computed(() => {
  switch (props.sequence.state) {
    case 'done':
      return props.sequence.page ? 'All set. The room is ready.' : 'All done. Thanks!';
    case 'failed':
      return props.sequence.message ?? 'Some steps didn’t finish.';
    case 'cancelled':
      return 'Stopped before the end.';
  }
  const yours = required.value.filter((s) => s.manual && s.status !== 'done').length;
  const count = `${finished.value} of ${required.value.length} done`;
  return yours ? `${count} · ${yours} for you to do` : count;
});
const failure = computed(() =>
  props.sequence.entityId ? failureFor(props.sequence.entityId, 'run')?.message : undefined,
);

/** The first step this one is held up by. */
function blocker(step: SequenceStep, index: number): SequenceStep | undefined {
  if (step.after) return step.after.map((i) => steps.value[i]).find((s) => s?.status !== 'done');
  // Without `after`, it waits for everything before it that isn't beside the list or optional.
  const before = steps.value.slice(0, index).filter((s) => !s.after && !s.optional);
  return before.find((s) => s.status !== 'done' && s.status !== 'failed');
}

function note(step: SequenceStep, index: number): string {
  switch (step.status) {
    case 'done':
      if (!step.manual) return 'Done';
      return step.by ? `Done · ${step.by}` : 'Done · Enlighten saw it';
    case 'failed':
      return step.message ?? 'Didn’t finish';
    case 'doing':
      return step.retry
        ? `Trying again · retry ${step.retry.attempt} of ${step.retry.of}`
        : 'Working on it…';
    case 'todo':
      if (step.optional) return 'Optional';
      return step.auto
        ? 'Ticks itself off when Enlighten sees it'
        : 'Tap the box when you’ve done it';
  }
  if (!running.value) return 'Not done';
  const held = blocker(step, index);
  return held?.manual || (held && step.after) ? `Waiting for: ${held.title}` : 'Up next';
}

/** The step whose guide is open. */
const guide = ref<number>();
const guideStep = computed(() =>
  guide.value === undefined ? undefined : steps.value[guide.value],
);
function finishGuide() {
  if (guide.value !== undefined) emit('confirm', guide.value);
  guide.value = undefined;
}
</script>

<template>
  <div class="screen checklist" role="dialog" aria-modal="true" :aria-label="heading">
    <div class="cl-panel" :inert="guideStep !== undefined">
      <div class="cl-head" :style="sequence.color ? { '--c': sequence.color } : undefined">
        <div class="cl-ic"><DashIcon name="power" /></div>
        <div class="grow">
          <h2>{{ heading }}</h2>
          <div class="sub" :class="{ failed: sequence.state === 'failed' }" role="status">
            {{ summary }}
          </div>
        </div>
      </div>
      <div class="cl-bar">
        <i :style="{ width: `${(finished / Math.max(required.length, 1)) * 100}%` }" />
      </div>
      <div class="cl-legend">
        <span><DashIcon name="zap" />Enlighten does these</span>
        <span class="you"
          ><DashIcon name="user" /><span>You do these. Tap <b>How to</b> for help.</span></span
        >
      </div>
      <ol class="cl-steps">
        <li
          v-for="(step, i) in steps"
          :key="i"
          class="cl-step"
          :class="[step.status, { manual: step.manual }]"
        >
          <button
            v-if="step.manual"
            type="button"
            class="cl-mark"
            :aria-label="`${step.title}: done`"
            :aria-pressed="step.status === 'done'"
            :disabled="step.status !== 'todo'"
            @click="emit('confirm', i)"
          >
            <DashIcon name="check" />
          </button>
          <span v-else class="cl-mark"
            ><DashIcon :name="step.status === 'failed' ? 'x' : 'check'"
          /></span>
          <div class="cl-txt">
            <b>{{ step.title }}</b><span>{{ note(step, i) }}</span>
          </div>
          <span v-if="step.manual" class="cl-tag"><DashIcon name="user" />You</span>
          <button v-if="step.help" type="button" class="btn cl-how" @click="guide = i">
            <DashIcon name="help" />How to
          </button>
        </li>
      </ol>
      <p v-if="failure" class="cl-failure" role="alert">{{ failure }}</p>
      <div class="cl-foot">
        <button type="button" class="btn ghost" @click="emit('cancel')">
          {{ running ? 'Stop' : 'Close' }}
        </button>
        <button
          v-if="running || sequence.page"
          type="button"
          class="btn"
          :class="{ solid: sequence.state === 'done' }"
          @click="emit('open')"
        >
          {{ sequence.openLabel }}
        </button>
      </div>
    </div>
    <GuideOverlay
      v-if="guideStep?.help"
      :topic="guideStep.help"
      :can-finish="guideStep.status === 'todo'"
      @done="finishGuide"
      @close="guide = undefined"
    />
  </div>
</template>
