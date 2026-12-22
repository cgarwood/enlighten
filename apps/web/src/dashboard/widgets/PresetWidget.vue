<script setup lang="ts">
/**
 * A large "start the room" button. Bound to a script (`entity`), it starts it on the server
 * and shows its progress; with `steps` it runs them in order here and shows their progress;
 * either way it then opens `page`. With neither, it runs `tap` and opens `page`.
 */
import type { Step, WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import { css, type WidgetContext } from '../runtime.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();

async function tap() {
  if (!(await props.ctx.confirmed())) return;
  await props.ctx.run(props.widget.tap);
  const { runtime } = props.ctx;
  const page = (props.widget.page as string | undefined) ?? runtime.dashboard.value.home;
  const steps = (props.widget.steps as Step[] | undefined) ?? [];
  const script = props.ctx.slot('run');
  if (script.id.value && script.has('run')) {
    runtime.followSequence({
      title: props.ctx.text('title', script.snapshot.value?.definition.name ?? 'Preset'),
      note: props.widget.note as string | undefined,
      openLabel: props.widget.open_label as string | undefined,
      page,
      color: css(props.ctx.value('color')),
      entityId: script.id.value,
    });
    return;
  }
  if (steps.length === 0) {
    // A preset that only runs `tap` stays put unless it names a page.
    if (props.widget.page !== undefined || props.widget.tap === undefined) runtime.navigate(page);
    return;
  }
  runtime.startSequence({
    title: props.ctx.text('title', 'Preset'),
    note: props.widget.note as string | undefined,
    openLabel: props.widget.open_label as string | undefined,
    page,
    color: css(props.ctx.value('color')),
    steps,
  });
}
</script>

<template>
  <button
    type="button"
    class="preset"
    :class="{ 'is-pending': ctx.tap.pending.value }"
    @click="tap"
  >
    <div class="ic"><DashIcon :name="ctx.text('icon', 'power')" /></div>
    <div class="t">
      <b>{{ ctx.text('title') }}</b>
      <span v-if="widget.subtitle">{{ ctx.text('subtitle') }}</span>
    </div>
    <DashIcon name="right" class="go" />
  </button>
</template>
