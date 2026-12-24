<script setup lang="ts">
/** The dashboard's own settings: title, theme, shell, who sees it, help, aliases, defaults. */
import { computed, onMounted, ref } from 'vue';
import { DashboardFile, Shell, HelpConfig } from '@enlighten/core/dashboard';
import { listsPanel, type PanelIdentity, type UserInfo } from '@enlighten/core';
import { api } from '../lib/api.ts';
import { useRooms } from '../lib/rooms.ts';
import { useEditor } from './context.ts';
import { shapeOf } from './fields.ts';
import SchemaForm from './fields/SchemaForm.vue';
import TextInput from './fields/TextInput.vue';
import ValueField from './fields/ValueField.vue';

const editor = useEditor();
const rooms = useRooms();
type RawMap = Record<string, unknown>;
const isMap = (v: unknown): v is RawMap => typeof v === 'object' && v !== null && !Array.isArray(v);

const root = computed<RawMap>(() => {
  const v = editor.files.value[editor.dashboardFile.value];
  return isMap(v) ? v : {};
});
const loc = computed(() => ({ file: editor.dashboardFile.value, path: [] as (string | number)[] }));
const readonly = computed(() => !editor.editable(editor.dashboardFile.value));

function set(key: string, value: unknown) {
  void editor.edit(loc.value, (r) => {
    const target = r as RawMap;
    if (value === undefined || value === '') delete target[key];
    else target[key] = value;
  });
}
function setIn(section: string, key: string, value: unknown) {
  const current = isMap(root.value[section]) ? { ...(root.value[section] as RawMap) } : {};
  if (value === undefined || value === '') delete current[key];
  else current[key] = value;
  set(section, Object.keys(current).length ? current : undefined);
}

const themes = computed(() =>
  Object.keys(editor.files.value)
    .filter((f) => /^themes\/[^/]+\.ya?ml$/.test(f))
    .map((f) => f.slice(7).replace(/\.ya?ml$/, '')),
);
const pages = computed(() => editor.dashboard.value?.pages ?? []);
const images = computed(() =>
  (editor.workspace.value?.assets ?? []).filter((a) => /\.(png|jpe?g|webp|gif|svg)$/i.test(a)),
);

// ---------- Access ----------
const ACCESS_KEYS = ['panels', 'technicians'] as const;
type AccessKey = (typeof ACCESS_KEYS)[number];
/** Everyone each list can name; undefined until loaded. */
const known = ref<Partial<Record<AccessKey, PanelIdentity[]>>>({});
const technician = (u: UserInfo) => ({ id: u.id, name: u.username });
onMounted(async () => {
  const [panels, users] = await Promise.all([
    api.panels().catch(() => undefined),
    api.users().catch(() => undefined),
  ]);
  known.value = {
    ...(panels ? { panels } : {}),
    ...(users ? { technicians: users.filter((u) => u.role === 'technician').map(technician) } : {}),
  };
});
const access = computed(() => (isMap(root.value.access) ? root.value.access : {}));
const listOf = (key: AccessKey) => {
  const v = access.value[key];
  return v === undefined || v === 'all' ? 'all' : (v as string[]);
};
/** A panel may be listed by its id, its name, or a name it had before. */
function toggle(key: AccessKey, who: PanelIdentity, on: boolean) {
  const current = listOf(key);
  const list = current === 'all' ? [] : current;
  const others = list.filter((name) => !listsPanel([name], who));
  setIn('access', key, on ? [...others, who.name] : others);
}
/** Names in the list that nobody has: removed since, or a typo. */
const strangers = (key: AccessKey) => {
  const list = listOf(key);
  const people = known.value[key];
  if (list === 'all' || !people) return [];
  return list.filter((name) => !people.some((who) => listsPanel([name], who)));
};

// ---------- Help ----------
const help = computed(() => root.value.help);
const helpOff = computed(() => help.value === false);
const helpShape = shapeOf(HelpConfig.options[1] as never);

const shellShape = Shell.shape;
const fileShape = DashboardFile.shape;
</script>

<template>
  <fieldset :disabled="readonly" class="space-y-5 p-4 text-sm">
    <p v-if="readonly" class="rounded-lg border border-live/40 bg-live/10 px-2.5 py-1.5 text-xs">
      This file says <span class="font-mono">editor: false</span>; change it in a text editor.
    </p>
    <div>
      <span class="ed-label">Notes</span>
      <TextInput
        :model-value="root.notes"
        name="notes"
        multiline
        @update:model-value="set('notes', $event)"
      />
    </div>
    <SchemaForm :shape="fileShape" :value="root" :only="['title', 'icon']" @set="set" />
    <label class="block">
      <span class="ed-label">Room</span>
      <select
        class="ed-input"
        :value="root.room ?? ''"
        @change="set('room', ($event.target as HTMLSelectElement).value || undefined)"
      >
        <option value="">none</option>
        <option v-for="r in rooms.list" :key="r.id" :value="r.id">{{ r.name }}</option>
        <option
          v-if="typeof root.room === 'string' && !rooms.list.some((r) => r.id === root.room)"
          :value="root.room"
        >
          {{ root.room }} (no such room)
        </option>
      </select>
    </label>
    <label class="block">
      <span class="ed-label">Theme</span>
      <select
        class="ed-input"
        :value="root.theme ?? ''"
        @change="set('theme', ($event.target as HTMLSelectElement).value || undefined)"
      >
        <option value="">default</option>
        <option v-for="t in themes" :key="t" :value="t">{{ t }}</option>
      </select>
    </label>
    <label class="block">
      <span class="ed-label">First page</span>
      <select
        class="ed-input"
        :value="root.home ?? ''"
        @change="set('home', ($event.target as HTMLSelectElement).value || undefined)"
      >
        <option value="">the first page</option>
        <option v-for="p in pages" :key="p.id" :value="p.id">{{ p.title }}</option>
      </select>
    </label>

    <details class="ed-section" open>
      <summary>Who sees it</summary>
      <div class="space-y-3">
        <div v-for="key in ACCESS_KEYS" :key="key">
          <div class="flex items-center justify-between">
            <span class="ed-label">{{ key === 'panels' ? 'Panels' : 'Technicians' }}</span>
            <label class="flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                :checked="listOf(key) === 'all'"
                @change="
                  setIn('access', key, ($event.target as HTMLInputElement).checked ? undefined : [])
                "
              />
              All
            </label>
          </div>
          <div v-if="listOf(key) !== 'all'" class="ed-card space-y-1">
            <label v-for="who in known[key]" :key="who.id" class="flex items-center gap-2">
              <input
                type="checkbox"
                :checked="listsPanel(listOf(key), who)"
                @change="toggle(key, who, ($event.target as HTMLInputElement).checked)"
              />
              {{ who.name }}
            </label>
            <label v-for="name in strangers(key)" :key="name" class="flex items-center gap-2">
              <input
                type="checkbox"
                checked
                @change="
                  toggle(key, { id: name, name }, ($event.target as HTMLInputElement).checked)
                "
              />
              {{ name }}
              <span class="ed-hint">{{
                key === 'panels' ? 'no such panel' : 'no such person'
              }}</span>
            </label>
            <p v-if="known[key]?.length === 0" class="ed-hint">None yet.</p>
          </div>
        </div>
        <p class="ed-hint">Admins always see every dashboard.</p>
      </div>
    </details>

    <details class="ed-section">
      <summary>Shell</summary>
      <div class="space-y-3">
        <label class="block">
          <span class="ed-label">Logo</span>
          <select
            class="ed-input"
            :value="(root.shell as RawMap | undefined)?.logo ?? ''"
            @change="
              setIn('shell', 'logo', ($event.target as HTMLSelectElement).value || undefined)
            "
          >
            <option value="">none</option>
            <option v-for="a in images" :key="a" :value="a">{{ a }}</option>
          </select>
        </label>
        <SchemaForm
          :shape="shellShape"
          :value="(root.shell as RawMap | undefined) ?? {}"
          :skip="['logo']"
          @set="(k, v) => setIn('shell', k, v)"
        />
        <ValueField
          name="breakpoints"
          :schema="fileShape.breakpoints"
          :model-value="root.breakpoints"
          hint="Widths in px where phone ends and desktop begins (default 700 and 1400)."
          @update:model-value="set('breakpoints', $event)"
        />
      </div>
    </details>

    <details class="ed-section">
      <summary>Help</summary>
      <div class="space-y-3">
        <label class="flex items-center gap-2">
          <input
            type="checkbox"
            :checked="!helpOff"
            @change="set('help', ($event.target as HTMLInputElement).checked ? undefined : false)"
          />
          Offer help on this dashboard
        </label>
        <SchemaForm
          v-if="!helpOff"
          :shape="helpShape"
          :value="isMap(help) ? help : {}"
          :hints="{
            topics: 'Topic ids or patterns, one per line: main/*, shared/**. Default: every topic.',
          }"
          @set="(k, v) => setIn('help', k, v)"
        />
      </div>
    </details>

    <details class="ed-section">
      <summary>Look and defaults</summary>
      <SchemaForm
        :shape="fileShape"
        :value="root"
        :only="['tokens', 'defaults', 'entities']"
        :hints="{
          tokens: 'Override the theme’s tokens for this dashboard.',
          defaults: 'Default keys per widget type, e.g. channel-strip: { max: 0.9 }.',
          entities: 'Aliases for this dashboard only; they override entities.yaml.',
        }"
        @set="set"
      />
    </details>
  </fieldset>
</template>
