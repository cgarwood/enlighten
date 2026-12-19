<script setup lang="ts">
/** An icon by name from the dashboard icon set; unknown names draw nothing. */
import { computed } from 'vue';
import { ICONS } from './icons.ts';

const props = defineProps<{ name: string | undefined }>();
// The paths are our own constants; config only chooses which one by name.
const paths = computed(() => (props.name ? (ICONS[props.name] ?? '') : ''));
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- trusted constants, chosen by name -->
  <svg v-if="paths" class="i" viewBox="0 0 24 24" aria-hidden="true" v-html="paths" />
</template>
