<script setup lang="ts">
/** Logo, site and room: the same block on the standby and lock screens. */
defineProps<{ logo: string | undefined; name: string; room: string }>();
</script>

<template>
  <div class="brand">
    <span v-if="logo" class="logo"
      ><img :src="logo" alt="" @error="($event.target as HTMLElement).style.display = 'none'"
    /></span>
    <div v-if="name || room">
      <div v-if="name" class="name">{{ name }}</div>
      <div v-if="room" class="room">{{ room }}</div>
    </div>
  </div>
</template>
