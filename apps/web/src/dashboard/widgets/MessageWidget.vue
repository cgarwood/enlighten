<script setup lang="ts">
/** An audience message: fill in its fields, then Show; Hide takes it down. */
import { computed, reactive, watch } from 'vue';
import type { MessageState } from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const slot = props.ctx.slot('message');
const state = computed(() => slot.state<MessageState>('message'));

/** What the operator has typed; a field they haven't touched follows the device. */
const draft = reactive<Record<string, string>>({});
const touched = new Set<string>();
watch(
  () => state.value?.fields,
  (fields) => {
    for (const field of fields ?? []) {
      if (!touched.has(field.name)) draft[field.name] = field.value;
    }
  },
  { immediate: true, deep: true },
);

function edit(name: string, value: string) {
  touched.add(name);
  draft[name] = value;
}

const suggestions = computed(
  () => (props.widget.suggestions as Record<string, string[]> | undefined) ?? {},
);

const visible = computed(() => {
  const pending = slot.pending('message');
  return typeof pending === 'boolean' ? pending : (state.value?.visible ?? false);
});

/** The message as it will read, with the typed values in place. */
const preview = computed(() =>
  (state.value?.text ?? '').replace(/\{([^}]+)\}/g, (whole, name: string) =>
    Object.hasOwn(draft, name) ? draft[name] || `{${name}}` : whole,
  ),
);

async function show() {
  if (!(await props.ctx.confirmed())) return;
  const fields = Object.fromEntries(
    (state.value?.fields ?? []).map((f) => [f.name, draft[f.name] ?? '']),
  );
  touched.clear();
  slot.send(
    'message',
    'show',
    { fields },
    { target: true, confirmedBy: (s) => (s as MessageState).visible },
  );
}

function hide() {
  slot.send(
    'message',
    'hide',
    {},
    { target: false, confirmedBy: (s) => !(s as MessageState).visible },
  );
}
</script>

<template>
  <section class="card message-w" :class="{ showing: visible }">
    <header class="seq-head">
      <div class="seq-title">
        <div class="label">{{ ctx.text('title') || slot.snapshot.value?.definition.name }}</div>
      </div>
      <span v-if="visible" class="pill warn">Showing</span>
    </header>
    <div v-for="field in state?.fields ?? []" :key="field.name" class="msg-field">
      <label class="search">
        <span class="field-name">{{ field.name }}</span>
        <input
          :value="draft[field.name] ?? ''"
          maxlength="2000"
          autocomplete="off"
          @input="edit(field.name, ($event.target as HTMLInputElement).value)"
          @keydown.enter="show"
        />
      </label>
      <div v-if="suggestions[field.name]?.length" class="chips">
        <button
          v-for="value in suggestions[field.name]"
          :key="value"
          type="button"
          class="btn"
          :class="{ active: draft[field.name] === value }"
          @click="edit(field.name, value)"
        >
          {{ value }}
        </button>
      </div>
    </div>
    <div class="msgbtns">
      <button
        type="button"
        class="btn solid"
        :class="{ 'is-pending': visible && slot.isPending('message') }"
        @click="show"
      >
        <DashIcon name="send" />{{ visible ? 'Update' : 'Show' }}
      </button>
      <button type="button" class="btn" :disabled="!visible" @click="hide">Hide</button>
    </div>
    <p v-if="visible" class="onstage">
      On screen: <b>{{ preview }}</b>
    </p>
    <p v-else class="onstage">{{ preview || 'Not showing.' }}</p>
  </section>
</template>
