<script setup lang="ts">
/** A list of conditions, all of which must hold (unless the group around it says otherwise). */
import CardList from './CardList.vue';
import ConditionCard from './ConditionCard.vue';
import { asList, CONDITION_TYPES, newCondition, type Path } from './model.ts';

defineProps<{ value: unknown; path: Path; addLabel?: string }>();
const emit = defineEmits<{ update: [value: unknown[]] }>();
</script>

<template>
  <CardList
    :items="asList(value)"
    :path="path"
    :options="CONDITION_TYPES"
    :add-label="addLabel ?? 'Add condition'"
    :create="newCondition"
    @update="emit('update', $event)"
  >
    <template #default="{ item, path: at, set, controls }">
      <ConditionCard :condition="item" :path="at" :controls="controls" @update="set" />
    </template>
  </CardList>
</template>
