<script setup lang="ts">
/** The dashboard's theme: tokens, colour scheme, stylesheets and widget defaults. Live on the canvas. */
import { computed, ref } from 'vue';
import { ThemeFile } from '@enlighten/core/dashboard';
import { useEditor } from './context.ts';
import NameDialog from './NameDialog.vue';
import SchemaForm from './fields/SchemaForm.vue';
import TextInput from './fields/TextInput.vue';

const editor = useEditor();
type RawMap = Record<string, unknown>;
const isMap = (v: unknown): v is RawMap => typeof v === 'object' && v !== null && !Array.isArray(v);

const themeId = computed(() => editor.dashboard.value?.theme.id ?? 'default');
const file = computed(
  () =>
    Object.keys(editor.files.value).find(
      (f) => f.replace(/\.ya?ml$/, '') === `themes/${themeId.value}`,
    ) ?? `themes/${themeId.value}.yaml`,
);
const value = computed<RawMap | undefined>(() => {
  const v = editor.files.value[file.value];
  return isMap(v) ? v : undefined;
});
const usedBy = computed(() =>
  Object.entries(editor.dashboardFiles.value)
    .filter(([id]) => id !== editor.dashboardId.value)
    .filter(([, f]) => {
      const d = editor.files.value[f];
      return isMap(d) && (d.theme ?? 'default') === themeId.value;
    })
    .map(([id]) => editor.titleOf(id)),
);
const readonly = computed(() => !editor.editable(file.value));

function set(key: string, v: unknown) {
  void editor.edit({ file: file.value, path: [] }, (r) => {
    const target = r as RawMap;
    if (v === undefined || v === '') delete target[key];
    else target[key] = v;
  });
}

function create() {
  editor.writeFile(file.value, { title: themeId.value, tokens: {} });
}
const copying = ref(false);
function copyAs(name: string) {
  void editor.batch(async () => {
    editor.writeFile(`themes/${name}.yaml`, { ...(value.value ?? {}), title: name } as never);
    await editor.edit({ file: editor.dashboardFile.value, path: [] }, (r) => {
      (r as RawMap).theme = name;
    });
  });
}
const shape = ThemeFile.shape;
</script>

<template>
  <div class="space-y-4 p-4 text-sm">
    <div class="flex items-center justify-between">
      <h2 class="text-base font-semibold">Theme: {{ themeId }}</h2>
      <button v-if="value" type="button" class="ed-btn small" @click="copying = true">
        Copy as new…
      </button>
      <NameDialog
        v-model:open="copying"
        title="Copy as a new theme"
        description="This dashboard switches to the copy; others keep this theme."
        file="themes/${name}.yaml"
        :initial="`${themeId}-copy`"
        action="Copy"
        :taken="(n) => editor.files.value[`themes/${n}.yaml`] !== undefined"
        @submit="copyAs"
      />
    </div>
    <p class="ed-hint">
      <span class="font-mono">{{ file }}</span>
      <template v-if="usedBy.length"
        >, also used by {{ usedBy.join(', ') }}: changes show there too.</template
      >
    </p>
    <div v-if="!value" class="space-y-2">
      <p class="text-ink-300">There is no {{ file }} yet; the built-in look is used.</p>
      <button type="button" class="ed-btn" @click="create">Create it</button>
    </div>
    <fieldset v-else :disabled="readonly" class="space-y-4">
      <div>
        <span class="ed-label">Notes</span>
        <TextInput
          :model-value="value.notes"
          name="notes"
          multiline
          @update:model-value="set('notes', $event)"
        />
      </div>
      <SchemaForm
        :shape="shape"
        :value="value"
        :skip="['notes', 'editor']"
        :hints="{
          extends: 'Another theme this one builds on.',
          css: 'Stylesheets next to the theme file, one per line.',
          tokens: 'Colours and sizes every widget uses. Changes show on the canvas at once.',
          fonts: 'Font stylesheet URLs, one per line.',
        }"
        @set="set"
      />
    </fieldset>
  </div>
</template>
