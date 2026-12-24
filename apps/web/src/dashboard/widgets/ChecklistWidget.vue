<script setup lang="ts">
/**
 * A checklist from the server (`checklist.<id>`): its sections and items to tick off, who ticked
 * each and when, a count, and Reset. The ticks live on the server, so every panel shows the
 * same list. The rows are the ones a script's manual steps use.
 */
import { computed } from 'vue';
import type { ChecklistMeta, ChecklistState } from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import { dateTime } from '../../lib/format.ts';
import ChecklistRow from '../ChecklistRow.vue';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';

type Item = ChecklistMeta['sections'][number]['items'][number];
type Tick = ChecklistState['items'][number];

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const slot = props.ctx.slot('checklist');
const meta = computed(
  () => slot.snapshot.value?.definition.capabilities.checklist as ChecklistMeta | undefined,
);
const state = computed(() => slot.state<ChecklistState>('checklist'));
const ticks = computed(() => new Map((state.value?.items ?? []).map((t) => [t.id, t])));
const title = computed(
  () => props.ctx.text('title') || slot.snapshot.value?.definition.name || 'Checklist',
);
const showReset = computed(() => props.widget.reset !== false);

/** A tap the server hasn't confirmed yet: the item, and what it asked for. */
const asked = computed(
  () => slot.pending('checklist') as { id: string; done: boolean } | undefined,
);
function done(item: Item): boolean {
  const pending = asked.value;
  if (pending && pending.id === item.id) return pending.done;
  return ticks.value.get(item.id)?.done ?? false;
}

function note(item: Item): string {
  const tick: Tick | undefined = ticks.value.get(item.id);
  if (done(item)) {
    if (!tick?.done || tick.at === undefined) return 'Done';
    const who = tick.automatic ? 'Enlighten saw it' : tick.by;
    return ['Done', who, dateTime(tick.at)].filter(Boolean).join(' · ');
  }
  if (item.auto) return 'Ticks itself off when Enlighten sees it';
  return item.optional ? 'Optional' : 'To do';
}

function tick(item: Item, target = !done(item)) {
  slot.send(
    'checklist',
    target ? 'check' : 'uncheck',
    { item: item.id },
    {
      target: { id: item.id, done: target },
      confirmedBy: (s) =>
        ((s as ChecklistState).items.find((t) => t.id === item.id)?.done ?? false) === target,
    },
  );
}

function openGuide(item: Item) {
  if (!item.help) return;
  props.ctx.runtime.guide(item.help, done(item) ? undefined : () => tick(item, true));
}

const count = computed(() => {
  const s = state.value;
  if (!s) return '';
  return s.complete ? `All ${s.total} done` : `${s.done} of ${s.total} done`;
});

async function reset() {
  const ok = await props.ctx.runtime.confirm(
    `Reset “${title.value}”? Every tick is cleared, on every panel.`,
  );
  if (ok) slot.send('checklist', 'reset');
}
</script>

<template>
  <section class="card checklist-w" :class="{ complete: state?.complete }">
    <header class="seq-head">
      <div class="seq-title">
        <b>{{ title }}</b>
        <span class="cl-count" role="status">{{ count }}</span>
      </div>
      <span v-if="state?.complete" class="pill on"><DashIcon name="check" />Complete</span>
      <button
        v-if="showReset"
        type="button"
        class="btn ghost cl-reset"
        :disabled="!slot.available.value || !state?.items.some((t) => t.done)"
        @click="reset"
      >
        <DashIcon name="reset" />Reset
      </button>
    </header>
    <div class="cl-bar">
      <i :style="{ width: `${((state?.done ?? 0) / Math.max(state?.total ?? 0, 1)) * 100}%` }" />
    </div>
    <div class="cl-sections">
      <template v-for="(section, s) in meta?.sections ?? []" :key="s">
        <h3 v-if="section.title" class="cl-section">{{ section.title }}</h3>
        <ol class="cl-steps">
          <ChecklistRow
            v-for="item in section.items"
            :key="item.id"
            :title="item.title"
            :note="note(item)"
            :status="done(item) ? 'done' : 'todo'"
            :manual="true"
            :disabled="!slot.available.value"
            :help="item.help"
            :pending="asked?.id === item.id"
            :class="{ optional: item.optional, auto: item.auto }"
            @tick="tick(item)"
            @help="openGuide(item)"
          />
        </ol>
      </template>
    </div>
  </section>
</template>
