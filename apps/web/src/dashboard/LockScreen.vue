<script setup lang="ts">
/**
 * The lock screen: why the panel is locked, an optional live-status pill, an optional
 * press-and-hold emergency button that works while locked, and a keypad for the PIN. The
 * server checks the PIN; this screen never knows it.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  durationMs,
  evaluateBoolean,
  evaluateValue,
  type ResolvedLock,
  type WidgetScope,
} from '@enlighten/core/dashboard';
import { api, ApiError } from '../lib/api.ts';
import BrandBlock from './BrandBlock.vue';
import DashIcon from './DashIcon.vue';
import type { DashboardRuntime } from './runtime.ts';

const props = defineProps<{
  dashboardId: string;
  lock: ResolvedLock;
  lockedAt: number;
  logo: string | undefined;
  name: string;
  room: string;
  time: string;
  scope: WidgetScope;
  runtime: DashboardRuntime;
}>();
const emit = defineEmits<{ unlocked: [] }>();

const text = (value: unknown, fallback = '') => {
  const out = evaluateValue(value, props.scope);
  return out === undefined || out === null ? fallback : String(out);
};

const title = computed(() => text(props.lock.title, 'Controls are locked'));
const at = computed(() =>
  new Date(props.lockedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
);
/** The message split around `{time}`, which is shown in bold. */
const message = computed(() =>
  text(props.lock.message, 'This panel was locked at {time}.').split('{time}'),
);
const status = computed(() => {
  const s = props.lock.status;
  if (!s || evaluateBoolean(s.visibility, props.scope) === false) return '';
  return text(s.text);
});

// ---------- Keypad ----------

const length = computed(() => props.lock.pin_length ?? 0);
const pin = ref('');
const bad = ref(false);
const checking = ref(false);
const hint = ref<string>();

async function press(key: string) {
  if (checking.value || bad.value) return;
  hint.value = undefined;
  pin.value = key === 'del' ? pin.value.slice(0, -1) : (pin.value + key).slice(0, length.value);
  if (pin.value.length < length.value) return;
  checking.value = true;
  try {
    await api.unlockDashboard(props.dashboardId, pin.value);
    pin.value = '';
    emit('unlocked');
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 403)) {
      hint.value = e instanceof Error ? e.message : String(e);
    }
    bad.value = true;
    window.setTimeout(() => {
      bad.value = false;
      pin.value = '';
    }, 450);
  } finally {
    checking.value = false;
  }
}

function onKey(event: KeyboardEvent) {
  if (!length.value) return;
  if (/^\d$/.test(event.key)) void press(event.key);
  else if (event.key === 'Backspace') void press('del');
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

// ---------- Emergency: press and hold ----------

const holding = ref(false);
const done = ref(false);
const holdMs = computed(() => durationMs(props.lock.emergency?.hold) ?? 2000);
let holdTimer = 0;
let doneTimer = 0;

function holdStart(event: PointerEvent) {
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  holding.value = true;
  window.clearTimeout(holdTimer);
  holdTimer = window.setTimeout(() => {
    holding.value = false;
    const emergency = props.lock.emergency;
    if (!emergency) return;
    props.runtime.run(emergency.tap);
    done.value = true;
    window.clearTimeout(doneTimer);
    doneTimer = window.setTimeout(() => (done.value = false), 4000);
  }, holdMs.value);
}
function holdEnd() {
  window.clearTimeout(holdTimer);
  holding.value = false;
}
onBeforeUnmount(() => {
  window.clearTimeout(holdTimer);
  window.clearTimeout(doneTimer);
});

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];
</script>

<template>
  <div class="screen lockscreen" :class="{ 'no-pin': !length }" role="dialog" aria-modal="true">
    <div class="wall blur" />
    <div class="layout">
      <section class="left">
        <div class="top">
          <BrandBlock :logo="logo" :name="name" :room="room" />
          <span class="clock">{{ time }}</span>
        </div>
        <div class="msg">
          <div class="lockmark"><DashIcon name="lock" /></div>
          <h1>{{ title }}</h1>
          <p class="why">
            <template v-for="(part, i) in message" :key="i"
              ><b v-if="i > 0">{{ at }}</b
              >{{ part }}</template
            >
          </p>
          <div v-if="status" class="glass live"><span class="rec" />{{ status }}</div>
        </div>
        <button
          v-if="lock.emergency"
          type="button"
          class="emergency"
          :class="{ holding }"
          :style="{ '--hold': `${holdMs}ms` }"
          @pointerdown="holdStart"
          @pointerup="holdEnd"
          @pointercancel="holdEnd"
          @lostpointercapture="holdEnd"
          @contextmenu.prevent
        >
          <span class="fill" />
          <DashIcon :name="lock.emergency.icon ?? 'alert'" />
          <div>
            <b>{{ done ? (lock.emergency.done ?? 'Done') : lock.emergency.title }}</b>
            <span>{{
              lock.emergency.subtitle ??
              `Press and hold for ${Math.round(holdMs / 100) / 10} seconds. Works while locked.`
            }}</span>
          </div>
        </button>
      </section>

      <section v-if="length" class="glass pin">
        <h2>Unlock</h2>
        <div class="hint">{{ hint ?? text(lock.hint, 'Enter the PIN') }}</div>
        <div class="dots" :class="{ bad }">
          <span v-for="n in length" :key="n" :class="{ f: n <= pin.length }" />
        </div>
        <div class="keys">
          <template v-for="key in KEYS" :key="key">
            <span v-if="key === ''" />
            <button
              v-else-if="key === 'del'"
              type="button"
              class="key plain"
              aria-label="Delete"
              @click="press('del')"
            >
              <DashIcon name="backspace" />
            </button>
            <button v-else type="button" class="key" @click="press(key)">{{ key }}</button>
          </template>
        </div>
      </section>
    </div>
  </div>
</template>
