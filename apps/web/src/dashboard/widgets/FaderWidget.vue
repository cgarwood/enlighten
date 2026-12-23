<script setup lang="ts">
/** A level fader with optional dB scale, meter and readout. */
import { computed, ref } from 'vue';
import { formatDb, type WidgetConfig } from '@enlighten/core/dashboard';
import type { WidgetContext } from '../runtime.ts';
import FaderControl from './FaderControl.vue';
import MeterBars from './MeterBars.vue';
import { DLIVE_TICKS, dliveDbToPosition, dlivePositionToDb, levelDb } from './shared.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const level = props.ctx.slot('level');
const meter = props.ctx.slot('meter');
const dragging = ref<number | undefined>();

const scale = computed(() => props.widget.scale === 'dlive');
const showMeter = computed(() => props.widget.meter !== false && meter.has('meter'));
const horizontal = computed(() => props.widget.orientation === 'horizontal');
const orientation = computed(
  () => props.widget.orientation as 'vertical' | 'horizontal' | undefined,
);
const min = computed(() => props.widget.min as number | undefined);
const max = computed(() => props.widget.max as number | undefined);

const readout = computed(() => {
  const pending = level.pending('level');
  const position = dragging.value ?? (typeof pending === 'number' ? pending : undefined);
  if (position !== undefined) {
    return scale.value ? { db: dlivePositionToDb(position) } : { percent: position };
  }
  const state = level.state<{ value: number; db?: number }>('level');
  const db = levelDb(state, scale.value);
  if (db !== undefined) return { db };
  return { percent: state?.value ?? 0 };
});
</script>

<template>
  <section class="card fader-widget" :class="{ horizontal }">
    <div v-if="widget.title" class="label">{{ ctx.text('title') }}</div>
    <div class="body">
      <div v-if="scale && !horizontal" class="scale">
        <span
          v-for="tick in DLIVE_TICKS"
          :key="tick"
          :class="{ zero: tick === 0 }"
          :style="{ '--p': dliveDbToPosition(tick) * 100 }"
          >{{ tick > 0 ? `+${tick}` : tick }}</span
        >
        <span :style="{ '--p': 0 }">−∞</span>
      </div>
      <span v-else-if="!horizontal" />
      <FaderControl
        :handle="level"
        :orientation="orientation"
        :min="min"
        :max="max"
        :jump="widget.touch === 'jump'"
        @dragging="dragging = $event"
      />
      <MeterBars v-if="showMeter && !horizontal" :handle="meter" />
    </div>
    <div
      v-if="widget.readout !== false"
      class="readout"
      :class="{ pending: dragging !== undefined || level.isPending('level') }"
    >
      <template v-if="readout.db !== undefined"
        >{{ formatDb(readout.db) }} <small>dB</small></template
      >
      <template v-else>{{ Math.round((readout.percent ?? 0) * 100) }}<small>%</small></template>
    </div>
  </section>
</template>
