<script setup lang="ts">
/** Text: a heading, an instruction, or a live value from a template. */
import type { WidgetConfig } from '@enlighten/core/dashboard';
import DashIcon from '../DashIcon.vue';
import type { WidgetContext } from '../runtime.ts';

defineProps<{ widget: WidgetConfig; ctx: WidgetContext }>();
</script>

<template>
  <div class="text" :class="[widget.size ?? 'md', widget.align ?? 'start']">
    <DashIcon v-if="widget.icon" :name="ctx.text('icon')" />
    <span>{{ ctx.text('text') || ctx.text('title') }}</span>
  </div>
</template>
