<script setup lang="ts">
/** How to do a manual step: a help topic with pictures, on tabs if it asks for them. */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { HelpGuide } from '@enlighten/core/dashboard';
import { api } from '../lib/api.ts';
import DashIcon from './DashIcon.vue';

const props = defineProps<{
  /** `equipment/sound`, or `equipment/sound#turn-on` to open at a tab. */
  topic: string;
  /** The step is open, so it can be marked as done here. */
  canFinish: boolean;
}>();
const emit = defineEmits<{ done: []; close: [] }>();

const shown = ref(props.topic);
const guide = ref<HelpGuide>();
const error = ref<string>();
const tab = ref<string>();
const body = ref<HTMLElement>();

watch(
  shown,
  async (topic) => {
    const [id = '', wanted] = topic.split('#');
    error.value = undefined;
    try {
      const loaded = await api.helpGuide(id);
      if (shown.value !== topic) return;
      guide.value = loaded;
      tab.value = (loaded.tabs?.find((t) => t.id === wanted) ?? loaded.tabs?.[0])?.id;
    } catch (e) {
      if (shown.value === topic) error.value = e instanceof Error ? e.message : String(e);
    }
  },
  { immediate: true },
);
const html = computed(
  () => guide.value?.tabs?.find((t) => t.id === tab.value)?.html ?? guide.value?.html,
);
watch(html, () => void nextTick(() => body.value?.scrollTo({ top: 0 })));

/** Links to other topics open them here. */
function onBodyClick(event: MouseEvent) {
  const link = (event.target as HTMLElement).closest<HTMLElement>('[data-topic]');
  if (!link) return;
  event.preventDefault();
  shown.value = `${link.dataset.topic!}${link.getAttribute('href') ?? ''}`;
}

const onKey = (event: KeyboardEvent) => event.key === 'Escape' && emit('close');
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div
    class="guide"
    role="dialog"
    aria-modal="true"
    :aria-label="guide?.title ?? 'How to'"
    @click.self="emit('close')"
  >
    <div class="guide-panel">
      <div class="guide-head">
        <div class="cl-ic"><DashIcon :name="guide?.icon ?? 'help'" /></div>
        <div class="grow">
          <div class="label">How to</div>
          <h2>{{ guide?.title }}</h2>
        </div>
        <div v-if="guide?.tabs?.length" class="seg">
          <button
            v-for="t in guide.tabs"
            :key="t.id"
            type="button"
            class="btn"
            :class="{ active: t.id === tab }"
            @click="tab = t.id"
          >
            {{ t.title }}
          </button>
        </div>
        <button type="button" class="help-close" aria-label="Close" @click="emit('close')">
          <DashIcon name="x" />
        </button>
      </div>
      <p v-if="error" class="guide-body help-body">{{ error }}</p>
      <!-- eslint-disable vue/no-v-html -- rendered by the server, raw HTML turned off -->
      <article v-else ref="body" class="guide-body help-body" @click="onBodyClick" v-html="html" />
      <!-- eslint-enable vue/no-v-html -->
      <div v-if="canFinish" class="guide-foot">
        <span>Finished this step?</span>
        <button type="button" class="btn" @click="emit('close')">Not yet</button>
        <button type="button" class="btn solid" @click="emit('done')">
          <DashIcon name="check" />Mark as done
        </button>
      </div>
    </div>
  </div>
</template>
