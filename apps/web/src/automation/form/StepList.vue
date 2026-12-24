<script setup lang="ts">
/** A list of steps, run in order. `topLevel`: a routine's own steps, where `id` and `after` work. */
import CardList from './CardList.vue';
import StepCard from './StepCard.vue';
import { asList, newStep, STEP_KINDS, type Path, type StepKind } from './model.ts';

defineProps<{ value: unknown; path: Path; topLevel?: boolean }>();
const emit = defineEmits<{ update: [value: unknown[]] }>();
const create = (kind: string) => newStep(kind as StepKind);
</script>

<template>
  <CardList
    :items="asList(value)"
    :path="path"
    :options="STEP_KINDS"
    add-label="Add step"
    :create="create"
    @update="emit('update', $event)"
  >
    <template #default="{ item, index, path: at, set, controls }">
      <StepCard
        :step="item"
        :path="at"
        :siblings="asList(value)"
        :index="index"
        :top-level="topLevel ?? false"
        :controls="controls"
        @update="set"
      />
    </template>
  </CardList>
</template>
