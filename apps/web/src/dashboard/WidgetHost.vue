<script setup lang="ts">
/**
 * Wraps every widget with what all of them share: placement in the grid, visibility,
 * `disabled`, tokens and accent colour, the offline look with its reason, the read-only look of
 * a variable this panel may not change, and the last command failure. The widget component itself only draws its controls.
 */
import { computed, type Component } from 'vue';
import type { CapabilityType } from '@enlighten/core';
import type { WidgetConfig } from '@enlighten/core/dashboard';
import { useEditBridge } from './editing.ts';
import { live } from '../lib/live.ts';
import { css, useWidget } from './runtime.ts';
import BrowserWidget from './widgets/BrowserWidget.vue';
import ButtonWidget from './widgets/ButtonWidget.vue';
import ChannelStripWidget from './widgets/ChannelStripWidget.vue';
import ChecklistWidget from './widgets/ChecklistWidget.vue';
import ClockWidget from './widgets/ClockWidget.vue';
import DateTimeWidget from './widgets/DateTimeWidget.vue';
import NumberWidget from './widgets/NumberWidget.vue';
import CueListWidget from './widgets/CueListWidget.vue';
import FaderWidget from './widgets/FaderWidget.vue';
import GroupWidget from './widgets/GroupWidget.vue';
import LabelWidget from './widgets/LabelWidget.vue';
import LightWidget from './widgets/LightWidget.vue';
import LiveButtonWidget from './widgets/LiveButtonWidget.vue';
import MessageWidget from './widgets/MessageWidget.vue';
import MusicLibraryWidget from './widgets/MusicLibraryWidget.vue';
import NowNextWidget from './widgets/NowNextWidget.vue';
import NowPlayingWidget from './widgets/NowPlayingWidget.vue';
import PresetWidget from './widgets/PresetWidget.vue';
import SlideGridWidget from './widgets/SlideGridWidget.vue';
import SourcePickerWidget from './widgets/SourcePickerWidget.vue';
import StatusWidget from './widgets/StatusWidget.vue';
import TextEntryWidget from './widgets/TextEntryWidget.vue';
import ToggleWidget from './widgets/ToggleWidget.vue';
import VideoWidget from './widgets/VideoWidget.vue';

const COMPONENTS: Record<string, Component> = {
  group: GroupWidget,
  label: LabelWidget,
  button: ButtonWidget,
  toggle: ToggleWidget,
  fader: FaderWidget,
  'channel-strip': ChannelStripWidget,
  'source-picker': SourcePickerWidget,
  status: StatusWidget,
  clock: ClockWidget,
  'now-playing': NowPlayingWidget,
  'music-library': MusicLibraryWidget,
  light: LightWidget,
  preset: PresetWidget,
  'slide-grid': SlideGridWidget,
  'now-next': NowNextWidget,
  'cue-list': CueListWidget,
  browser: BrowserWidget,
  'live-button': LiveButtonWidget,
  message: MessageWidget,
  checklist: ChecklistWidget,
  'text-entry': TextEntryWidget,
  number: NumberWidget,
  datetime: DateTimeWidget,
  video: VideoWidget,
};

const props = defineProps<{ widget: WidgetConfig; placement: Record<string, string> }>();
const ctx = useWidget(() => props.widget);

const bridge = useEditBridge();
const editKey = computed(() => bridge?.keyOf(props.widget));
const overlaps = computed(() => (editKey.value ? bridge?.overlaps(editKey.value) : undefined));
const selected = computed(
  () => editKey.value !== undefined && bridge?.selected() === editKey.value,
);
/** While editing, hidden widgets still show (dimmed), so they can be found and changed. */
const hiddenNow = computed(() => !ctx.bool('visibility', true));
const visible = computed(() => !!bridge || !hiddenNow.value);
const disabled = computed(() => ctx.bool('disabled', false));

/** The first slot the config names an entity for decides whether the widget is offline. */
const primary = computed(() => {
  for (const name of Object.keys(ctx.spec.value?.slots ?? {})) {
    const slot = ctx.slot(name);
    if (slot.configured.value) return slot;
  }
  return undefined;
});
/** These do nothing but their `tap`, when they have one. */
const TAP_ONLY = ['button', 'toggle'];
const offlineReason = computed(
  () =>
    primary.value?.reason.value ??
    (TAP_ONLY.includes(props.widget.type) ? ctx.tap.reason.value : undefined),
);

/** The server won't take changes to it from here (a variable's change rule): why, if so. */
const readOnlyReason = computed(() => {
  const id = primary.value?.id.value;
  return id === undefined ? undefined : live.readOnly.get(id);
});

const failure = computed(() => {
  for (const [name, spec] of Object.entries(ctx.spec.value?.slots ?? {})) {
    for (const capability of spec.capabilities as CapabilityType[]) {
      const message = ctx.slot(name).failure(capability);
      if (message) return message;
    }
  }
  return ctx.tap.failure.value;
});

const hostStyle = computed(() => {
  const style: Record<string, string> = { ...props.placement };
  for (const [name, value] of Object.entries(props.widget.tokens ?? {})) {
    style[`--${name}`] = String(css(value) ?? value);
  }
  // The widget's own colour, else the one its entity has on the device (a macro's colour).
  const color = css(ctx.value('color')) ?? primary.value?.snapshot.value?.definition.color;
  if (color) style['--c'] = color;
  return style;
});

/** `background`, `style` and `class` go on the widget's own card. */
const innerStyle = computed(() => {
  const style: Record<string, string> = {};
  const background = css(ctx.value('background'));
  if (background) style.background = background;
  for (const [name, raw] of Object.entries(props.widget.style ?? {})) {
    const value = css(ctx.evaluate(raw));
    if (value !== undefined) style[name] = value;
  }
  return style;
});
const innerClass = computed(() => ctx.text('class'));
</script>

<template>
  <div
    v-if="visible"
    class="w"
    :class="[
      `w-${widget.type}`,
      {
        'is-offline': offlineReason !== undefined,
        'is-readonly': offlineReason === undefined && readOnlyReason !== undefined,
        'is-disabled': disabled,
        'edit-selected': selected,
        'edit-hidden': bridge && hiddenNow,
        'edit-locked': editKey && bridge?.readonly(editKey),
        'edit-overlap': overlaps?.length,
      },
    ]"
    :style="hostStyle"
    :data-widget="widget.id"
    :data-edit-key="editKey"
    :title="overlaps?.length ? `Overlaps ${overlaps.join(', ')}` : undefined"
  >
    <component
      :is="COMPONENTS[widget.type]"
      :widget="widget"
      :ctx="ctx"
      :style="innerStyle"
      :class="innerClass"
    />
    <span v-if="offlineReason" class="why">{{ offlineReason }}</span>
    <span v-else-if="readOnlyReason" class="why">{{ readOnlyReason }}</span>
    <p v-else-if="failure" class="fail" role="alert">{{ failure }}</p>
    <span v-if="selected && !bridge?.readonly(editKey!)" class="edit-ui edit-resize" />
  </div>
</template>
