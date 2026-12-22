<script setup lang="ts">
/**
 * Which feedbacks of a Companion module to watch: a name for each, the feedback, and its options.
 * The setting itself is text (see module-feedbacks.ts in core), which can also be edited as such,
 * and has to be until the device exists: a module only says what it has once it runs.
 */
import { computed, ref, watch } from 'vue';
import {
  formatFeedbacks,
  makeEntityId,
  parseFeedbacks,
  slugify,
  type WatchedFeedback,
} from '@enlighten/core';
import ModuleActionField from '../../editor/fields/ModuleActionField.vue';
import '../../editor/editor.css';
import { live } from '../../lib/live.ts';

const props = defineProps<{
  label: string;
  description?: string | undefined;
  deviceId?: string | undefined;
  modelValue: string;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const entityId = computed(() =>
  props.deviceId && live.site && live.room
    ? makeEntityId({
        site: live.site.id,
        room: live.room.id,
        device: props.deviceId,
        entity: 'module',
      })
    : undefined,
);

/** Kept here too, because unfinished ones can't be read back from the text. */
const list = ref<WatchedFeedback[]>([]);
/** Why the text can't be shown as a list. */
const unreadable = ref<string>();
let written: string | undefined;
watch(
  () => props.modelValue,
  (text) => {
    if (text === written) return;
    try {
      list.value = parseFeedbacks(text);
      unreadable.value = undefined;
    } catch (error) {
      unreadable.value = (error as Error).message;
    }
  },
  { immediate: true },
);
const asText = ref(false);
const showText = computed(() => asText.value || !props.deviceId || unreadable.value !== undefined);

function write(next: WatchedFeedback[]) {
  list.value = next;
  written = formatFeedbacks(next);
  emit('update:modelValue', written);
}
const change = (index: number, patch: Partial<WatchedFeedback>) =>
  write(list.value.map((f, i) => (i === index ? { ...f, ...patch } : f)));

/** `name`, or `name-2`, `name-3`… when another has it. */
function freeName(name: string, index: number): string {
  const taken = (n: string) => list.value.some((f, i) => i !== index && f.name === n);
  let free = name;
  for (let n = 2; taken(free); n++) free = `${name}-${n}`;
  return free;
}
/** Names given by `choose`, which another choice may replace; one that was typed stays. */
const given = new Set<string>();
function rename(index: number, typed: string) {
  if (typed.trim()) change(index, { name: freeName(slugify(typed), index) });
}
function choose(index: number, params: { action?: string; options?: Record<string, unknown> }) {
  const current = list.value[index]!;
  const feedbackId = params.action ?? '';
  let { name } = current;
  if (feedbackId && feedbackId !== current.feedbackId && given.has(name)) {
    name = freeName(slugify(feedbackId), index);
    given.add(name);
  }
  const options = Object.fromEntries(
    Object.entries(params.options ?? {}).map(([id, value]) => [
      id,
      Array.isArray(value)
        ? value.join(', ')
        : typeof value === 'object'
          ? JSON.stringify(value)
          : String(value),
    ]),
  );
  change(index, { name, feedbackId, options });
}
function add() {
  const name = freeName('feedback', -1);
  given.add(name);
  write([...list.value, { name, feedbackId: '', options: {} }]);
}
function typed(event: Event) {
  emit('update:modelValue', (event.target as HTMLInputElement).value);
}
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <div class="flex items-center justify-between">
      <span class="text-sm text-ink-300">{{ label }}</span>
      <button
        v-if="deviceId && !unreadable"
        type="button"
        class="text-xs text-ink-400 hover:text-ink-100"
        @click="asText = !asText"
      >
        {{ asText ? 'Edit as a list' : 'Edit as text' }}
      </button>
    </div>

    <template v-if="showText">
      <input
        type="text"
        class="h-11 w-full rounded-lg border border-ink-600 bg-ink-900 px-3 text-ink-100 outline-none focus:border-accent"
        :aria-label="label"
        autocomplete="off"
        spellcheck="false"
        :value="modelValue"
        @input="typed"
      />
      <span v-if="unreadable" class="text-sm text-live">{{ unreadable }}</span>
      <span v-if="!deviceId" class="text-xs text-ink-400">
        Once the device is added and connected, you can choose them from a list here.
      </span>
      <span v-else class="text-xs text-ink-400">{{ description }}</span>
    </template>

    <template v-else>
      <div v-for="(feedback, i) in list" :key="i" class="ed-card space-y-2">
        <div class="flex items-center gap-2">
          <input
            class="ed-input"
            aria-label="Name of the sensor"
            :value="feedback.name"
            @change="rename(i, ($event.target as HTMLInputElement).value)"
          />
          <button
            type="button"
            class="ed-btn small"
            :aria-label="`Stop watching ${feedback.name}`"
            @click="write(list.filter((_, j) => j !== i))"
          >
            ✕
          </button>
        </div>
        <ModuleActionField
          list="feedbacks"
          :entity-id="entityId"
          :model-value="{ action: feedback.feedbackId, options: feedback.options }"
          @update:model-value="choose(i, $event)"
        />
        <p v-if="!feedback.feedbackId" class="ed-hint">Choose a feedback, or take this one out.</p>
        <p v-else class="ed-hint">
          Becomes the sensor <span class="font-mono">feedback.{{ feedback.name }}</span>
        </p>
      </div>
      <div>
        <button type="button" class="ed-btn small" @click="add">Watch a feedback</button>
      </div>
      <span class="text-xs text-ink-400">
        Each becomes a sensor that automations and dashboards can follow. Saving a change restarts
        the module, so its equipment is out of reach for a moment.
      </span>
    </template>
  </div>
</template>
