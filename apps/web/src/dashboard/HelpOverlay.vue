<script setup lang="ts">
/**
 * The help sheet: topics down the side (grouped by category), the open topic's text beside
 * them. Topics come from Markdown files the server renders (see docs/dashboards.md, "Help").
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ResolvedHelp } from '@enlighten/core/dashboard';
import DashIcon from './DashIcon.vue';

const props = defineProps<{ help: ResolvedHelp; topic: string }>();
const emit = defineEmits<{ select: [topic: string]; close: [] }>();

const current = computed(
  () => props.help.topics.find((t) => t.id === props.topic) ?? props.help.topics[0],
);

/** The side list with a heading wherever the category changes. */
const items = computed(() =>
  props.help.topics.map((topic, i) => ({
    topic,
    heading:
      topic.category && topic.category !== props.help.topics[i - 1]?.category
        ? topic.category
        : undefined,
  })),
);

const body = ref<HTMLElement>();
watch(current, () => void nextTick(() => body.value?.scrollTo({ top: 0 })));

/** Links to other topics carry data-topic; follow them here instead of navigating. */
function onBodyClick(event: MouseEvent) {
  const link = (event.target as HTMLElement).closest<HTMLElement>('[data-topic]');
  if (!link) return;
  event.preventDefault();
  const id = link.dataset.topic!;
  if (props.help.topics.some((t) => t.id === id)) emit('select', id);
}

const onKey = (event: KeyboardEvent) => event.key === 'Escape' && emit('close');
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div
    class="help"
    role="dialog"
    aria-modal="true"
    :aria-label="help.title"
    @click.self="emit('close')"
  >
    <div class="help-panel">
      <aside class="help-side">
        <div class="help-title"><DashIcon name="help" />{{ help.title }}</div>
        <nav class="help-topics">
          <template v-for="{ topic: item, heading } in items" :key="item.id">
            <div v-if="heading" class="help-category">{{ heading }}</div>
            <button
              type="button"
              :class="{ active: item.id === current?.id }"
              @click="emit('select', item.id)"
            >
              {{ item.title }}
            </button>
          </template>
        </nav>
      </aside>
      <!-- eslint-disable-next-line vue/no-v-html -- rendered by the server, raw HTML turned off -->
      <article ref="body" class="help-body" @click="onBodyClick" v-html="current?.html" />
      <button type="button" class="help-close" aria-label="Close" @click="emit('close')">
        <DashIcon name="x" />
      </button>
    </div>
  </div>
</template>
