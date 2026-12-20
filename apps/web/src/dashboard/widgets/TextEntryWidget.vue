<script setup lang="ts">
/** Type text and show it, e.g. a stage message; ready-made texts fill the box, Clear takes it down. */
import { computed, ref } from 'vue';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const slot = props.ctx.slot('text');

const current = computed(() => {
  const pending = slot.pending('text');
  return typeof pending === 'string'
    ? pending
    : (slot.state<{ value: string }>('text')?.value ?? '');
});
const maxLength = computed(() => {
  const meta = slot.snapshot.value?.definition.capabilities.text as
    { maxLength?: number } | undefined;
  return meta?.maxLength ?? 4000;
});
const presets = computed(() => (props.widget.presets as string[] | undefined) ?? []);
const draft = ref('');

async function set(value: string) {
  if (!(await props.ctx.confirmed())) return;
  slot.send(
    'text',
    'set',
    { value },
    { target: value, confirmedBy: (s) => (s as { value: string }).value === value },
  );
}

function submit() {
  const value = draft.value.trim();
  if (value) void set(value);
}

function clear() {
  draft.value = '';
  void set('');
}
</script>

<template>
  <section class="card text-w">
    <div class="label">{{ ctx.text('title') || slot.snapshot.value?.definition.name }}</div>
    <form class="text-form" @submit.prevent="submit">
      <label class="search">
        <input
          v-model="draft"
          :placeholder="(widget.placeholder as string | undefined) ?? 'Type a message'"
          :maxlength="maxLength"
          autocomplete="off"
        />
      </label>
      <div v-if="presets.length" class="chips">
        <button
          v-for="preset in presets"
          :key="preset"
          type="button"
          class="btn"
          :class="{ active: draft === preset }"
          @click="draft = preset"
        >
          {{ preset }}
        </button>
      </div>
      <div class="msgbtns" :class="{ single: widget.clear === false }">
        <button type="submit" class="btn solid" :disabled="!draft.trim()">
          <DashIcon name="send" />Show
        </button>
        <button v-if="widget.clear !== false" type="button" class="btn" @click="clear">
          Clear
        </button>
      </div>
    </form>
    <p v-if="current" class="onstage" :class="{ 'is-pending': slot.isPending('text') }">
      Showing: <b>{{ current }}</b>
    </p>
    <p v-else class="onstage">Nothing showing.</p>
  </section>
</template>
