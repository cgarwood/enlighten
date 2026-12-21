<script setup lang="ts">
/**
 * The standby screen: logo, site and room, a large clock and date, a status line and buttons
 * on the left; the standby widgets (house lights, presets) in a column on the right.
 */
import { computed } from 'vue';
import {
  evaluateBoolean,
  evaluateValue,
  tokenValue,
  type ShellButton,
  type StandbyConfig,
  type WidgetScope,
} from '@enlighten/core/dashboard';
import BrandBlock from './BrandBlock.vue';
import DashIcon from './DashIcon.vue';
import GridLayout from './GridLayout.vue';

const props = defineProps<{
  standby: StandbyConfig;
  logo: string | undefined;
  name: string;
  room: string;
  time: string;
  date: string;
  home: string;
  scope: WidgetScope;
}>();
const emit = defineEmits<{ press: [button: ShellButton] }>();

const text = (value: unknown, fallback = '') => {
  const out = evaluateValue(value, props.scope);
  return out === undefined || out === null ? fallback : String(out);
};

const statusText = computed(() => text(props.standby.status?.text));
const SEVERITY: Record<string, string> = {
  ok: 'on',
  on: 'on',
  warning: 'warn',
  warn: 'warn',
  error: 'err',
  err: 'err',
};
const severity = computed(() => SEVERITY[text(props.standby.status?.severity)] ?? '');

const links = computed<ShellButton[]>(() =>
  (
    props.standby.links ?? [
      {
        title: 'Advanced controls',
        icon_end: 'right',
        tap: { action: 'navigate', page: props.home },
      },
    ]
  ).filter((link) => evaluateBoolean(link.visibility, props.scope) ?? true),
);

const style = computed(() => {
  const out: Record<string, string> = {};
  for (const [token, value] of Object.entries(props.standby.tokens ?? {})) {
    out[`--${token}`] = String(tokenValue(value));
  }
  if (props.standby.width) out['--side-width'] = `${props.standby.width}px`;
  return out;
});
</script>

<template>
  <div class="screen standby" :style="style">
    <div class="wall" />
    <div class="layout">
      <section class="left">
        <BrandBlock :logo="logo" :name="name" :room="room" />
        <div class="time">{{ time }}</div>
        <div class="date">{{ date }}</div>
        <div class="status">
          <span v-if="statusText" class="state"
            ><span class="dot" :class="severity" />{{ statusText }}</span
          >
          <button
            v-for="(link, i) in links"
            :key="i"
            type="button"
            class="link"
            :style="link.color ? { color: String(tokenValue(text(link.color))) } : undefined"
            @click="emit('press', link)"
          >
            <DashIcon v-if="link.icon" :name="text(link.icon)" />{{ text(link.title) }}
            <DashIcon v-if="link.icon_end" :name="text(link.icon_end)" />
          </button>
        </div>
      </section>

      <section class="side">
        <GridLayout
          :widgets="standby.widgets"
          :columns="standby.columns"
          :rows="standby.rows"
          :gap="standby.gap"
          :default-columns="1"
          :container="standby"
        />
      </section>
    </div>
  </div>
</template>
