<script setup lang="ts">
/**
 * A mixer channel as in the audio mockup: icon and name, the wireless pack's battery, mute
 * switch and RF bars (when bound), fader with scale and meter, dB readout and mute.
 */
import { computed, ref } from 'vue';
import { formatDb, type WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';
import FaderControl from './FaderControl.vue';
import MeterBars from './MeterBars.vue';
import { DLIVE_TICKS, dliveDbToPosition, dlivePositionToDb, levelDb, useToggle } from './shared.ts';

const props = defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
const level = props.ctx.slot('level');
const meter = props.ctx.slot('meter');
const battery = props.ctx.slot('battery');
const rf = props.ctx.slot('rf');
const pack = props.ctx.slot('pack');
const mute = useToggle(props.ctx.slot('mute'), ['mute']);
const dragging = ref<number | undefined>();

const scale = computed(() => props.widget.scale === 'dlive');
const min = computed(() => props.widget.min as number | undefined);
const max = computed(() => props.widget.max as number | undefined);
const showMeter = computed(() => props.widget.meter !== false && meter.has('meter'));

const sensor = (slot: typeof battery) => slot.state<{ value: unknown }>('sensor')?.value;
const wireless = computed(() => {
  if (battery.id.value === undefined && rf.id.value === undefined) return undefined;
  // No reading (the pack is off) is not an empty battery.
  const percent = Number(sensor(battery) ?? NaN);
  const bars = Number(sensor(rf) ?? 0);
  const packState = sensor(pack);
  return {
    battery: Number.isFinite(percent) ? Math.round(percent) : undefined,
    low: Number.isFinite(percent) && percent <= Number(props.widget.low_battery ?? 20),
    bars: Number.isFinite(bars) ? bars : 0,
    pack: typeof packState === 'string' ? packState : undefined,
    offline: !battery.available.value && !rf.available.value,
  };
});

const readout = computed(() => {
  const pending = level.pending('level');
  const position = dragging.value ?? (typeof pending === 'number' ? pending : undefined);
  if (position !== undefined) {
    return scale.value ? formatDb(dlivePositionToDb(position)) : `${Math.round(position * 100)}`;
  }
  const state = level.state<{ value: number; db?: number }>('level');
  const db = levelDb(state, scale.value);
  if (db !== undefined) return formatDb(db);
  return state ? `${Math.round(state.value * 100)}` : '';
});
const unit = computed(() =>
  scale.value || level.state<{ db?: number }>('level')?.db !== undefined ? 'dB' : '%',
);

async function tapMute() {
  if (await props.ctx.run(props.widget.tap)) return;
  if (await props.ctx.confirmed()) mute.toggle();
}
</script>

<template>
  <section class="card strip" :class="{ muted: mute.on.value }">
    <div class="hd">
      <div class="top">
        <div v-if="widget.icon" class="ic"><DashIcon :name="ctx.text('icon')" /></div>
        <div>
          <b>{{ ctx.text('title') || level.snapshot.value?.definition.name }}</b>
          <span>{{ ctx.text('subtitle') }}</span>
        </div>
      </div>
      <div v-if="wireless" class="rf" :class="{ low: wireless.low }">
        <template v-if="wireless.offline">Receiver offline</template>
        <template v-else>
          <span class="batt" :style="{ '--b': wireless.battery ?? 0 }" />{{
            wireless.battery ?? '–'
          }}%
          <span v-if="wireless.pack === 'off'" class="pack-off">Pack off</span>
          <span
            v-else-if="wireless.pack"
            class="pack"
            :class="wireless.pack"
            :title="`Mic switch ${wireless.pack === 'muted' ? 'off' : 'on'}`"
            ><DashIcon :name="wireless.pack === 'muted' ? 'micoff' : 'mic'"
          /></span>
          <span class="sig"
            ><i v-for="n in 4" :key="n" :class="{ lit: n <= wireless.bars }"
          /></span>
        </template>
      </div>
    </div>
    <div class="body">
      <div class="scale">
        <template v-if="scale">
          <span
            v-for="tick in DLIVE_TICKS"
            :key="tick"
            :class="{ zero: tick === 0 }"
            :style="{ '--p': dliveDbToPosition(tick) * 100 }"
            >{{ tick > 0 ? `+${tick}` : tick }}</span
          >
          <span :style="{ '--p': 0 }">−∞</span>
        </template>
      </div>
      <FaderControl
        :handle="level"
        :min="min"
        :max="max"
        :jump="widget.touch === 'jump'"
        @dragging="dragging = $event"
      />
      <MeterBars v-if="showMeter" :handle="meter" />
      <span v-else />
    </div>
    <div
      v-if="widget.readout !== false"
      class="readout"
      :class="{ pending: dragging !== undefined || level.isPending('level') }"
    >
      {{ readout }} <small>{{ unit }}</small>
    </div>
    <button
      v-if="mute.capability.value"
      type="button"
      class="btn mute"
      :class="{
        active: mute.on.value,
        'is-pending': mute.pending.value !== undefined || ctx.tap.pending.value,
      }"
      :aria-pressed="mute.on.value"
      @click="tapMute"
    >
      <DashIcon name="mute" />{{ mute.on.value ? 'Muted' : 'Mute' }}
    </button>
  </section>
</template>
