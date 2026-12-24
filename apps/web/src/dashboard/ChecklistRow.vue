<script setup lang="ts">
/**
 * One row of a list a person ticks off: a script's step or a checklist's item. A box to tick
 * (or the server's mark), the title, a note under it (who ticked it and when, what it waits
 * for), and How to when it has a guide.
 */
import DashIcon from './DashIcon.vue';

defineProps<{
  title: string;
  note: string;
  /** `todo`, `done`, `waiting`, `doing`, `failed`: how it looks. */
  status: string;
  /** A person ticks it: a box to tap instead of the server's mark. */
  manual: boolean;
  /** The box can't be tapped now. */
  disabled?: boolean;
  /** The "You" tag, beside the server's own steps. */
  tag?: boolean;
  /** Its guide's help topic. */
  help?: string | undefined;
  /** A tap is on its way to the server. */
  pending?: boolean;
}>();
const emit = defineEmits<{ tick: []; help: [] }>();
</script>

<template>
  <li class="cl-step" :class="[status, { manual, 'is-pending': pending }]">
    <button
      v-if="manual"
      type="button"
      class="cl-mark"
      :aria-label="`${title}: done`"
      :aria-pressed="status === 'done'"
      :disabled="disabled"
      @click="emit('tick')"
    >
      <DashIcon name="check" />
    </button>
    <span v-else class="cl-mark"><DashIcon :name="status === 'failed' ? 'x' : 'check'" /></span>
    <div class="cl-txt">
      <b>{{ title }}</b><span>{{ note }}</span>
    </div>
    <span v-if="tag" class="cl-tag"><DashIcon name="user" />You</span>
    <button v-if="help" type="button" class="btn cl-how" @click="emit('help')">
      <DashIcon name="help" />How to
    </button>
  </li>
</template>
