<script setup lang="ts">
/** A list of triggers: any of them starts it. */
import CardList from './CardList.vue';
import TriggerCard from './TriggerCard.vue';
import { asList, newTrigger, TRIGGER_TYPES, type Path } from './model.ts';

defineProps<{ value: unknown; path: Path }>();
const emit = defineEmits<{ update: [value: unknown[]] }>();
</script>

<template>
  <CardList
    :items="asList(value)"
    :path="path"
    :options="TRIGGER_TYPES"
    add-label="Add trigger"
    :create="newTrigger"
    @update="emit('update', $event)"
  >
    <template #default="{ item, path: at, set, controls }">
      <TriggerCard :trigger="item" :path="at" :controls="controls" @update="set" />
    </template>
  </CardList>
</template>
