<script setup lang="ts">
/** A modal dialog with a title, optional description, and whatever content goes in it. */
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';

defineProps<{ title: string; description?: string | undefined; wide?: boolean }>();
const open = defineModel<boolean>('open', { required: true });
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-40 bg-black/60" />
      <DialogContent
        class="fixed left-1/2 top-1/2 z-50 max-h-[90vh] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-ink-700 bg-ink-850 p-6"
        :class="wide ? 'w-[min(40rem,92vw)]' : 'w-[min(28rem,92vw)]'"
      >
        <DialogTitle class="text-xl font-semibold">{{ title }}</DialogTitle>
        <DialogDescription v-if="description" class="mt-2 text-sm text-ink-300">
          {{ description }}
        </DialogDescription>
        <div class="mt-5">
          <slot />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
