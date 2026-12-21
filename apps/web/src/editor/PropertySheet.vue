<script setup lang="ts">
/**
 * The property sheet: everything about the selected widget, or the page (or standby / lock
 * screen) when nothing is selected. Fields come from the widget's schema; anything else is in
 * the YAML box at the bottom.
 */
import { computed } from 'vue';
import {
  Lock,
  Page,
  Standby,
  TemplateFile,
  WIDGETS,
  pickBreakpoint,
  widgetBase,
  type WidgetSpec,
} from '@enlighten/core/dashboard';
import { useEditor } from './context.ts';
import { humanize } from './fields.ts';
import { locKey } from './store.ts';
import EntityField from './fields/EntityField.vue';
import ParamsField from './fields/ParamsField.vue';
import SchemaForm from './fields/SchemaForm.vue';
import TextInput from './fields/TextInput.vue';
import YamlField from './fields/YamlField.vue';

const editor = useEditor();

type RawMap = Record<string, unknown>;
const isMap = (v: unknown): v is RawMap => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the sheet is about: the selection, else the page or screen. */
const target = computed(() => {
  const sel = editor.selection.value;
  if (sel && isMap(sel.value)) {
    const v = sel.value;
    if (/^templates\/[^/]+\.ya?ml$/.test(sel.loc.file) && sel.loc.path.length === 0) {
      return { key: sel.key, loc: sel.loc, value: v, what: 'template' } as const;
    }
    const isPage =
      sel.loc.path.at(-2) === 'pages' ||
      (sel.loc.path.length === 0 && 'widgets' in v && 'id' in v && !('type' in v));
    return {
      key: sel.key,
      loc: editor.locOf(sel.key),
      value: v,
      what: isPage ? 'page' : 'widget',
    } as const;
  }
  if (editor.screen.value !== 'page') {
    const file = editor.dashboardFile.value;
    const root = editor.files.value[file];
    const name = editor.screen.value;
    const value = isMap(root) && isMap(root[name]) ? root[name] : {};
    return {
      key: locKey({ file, path: [name] }),
      loc: { file, path: [name] },
      value,
      what: name,
    } as const;
  }
  const loc = editor.pageLoc.value;
  if (!loc) return undefined;
  const value = editor.files.value[loc.file];
  let node: unknown = value;
  for (const k of loc.path)
    node = isMap(node) || Array.isArray(node) ? (node as RawMap)[k as string] : undefined;
  return isMap(node) ? ({ key: locKey(loc), loc, value: node, what: 'page' } as const) : undefined;
});

const template = computed(() => {
  const v = target.value?.value;
  if (target.value?.what !== 'widget' || typeof v?.use !== 'string') return undefined;
  const file = Object.keys(editor.files.value).find(
    (f) => f.replace(/\.ya?ml$/, '') === `templates/${v.use}`,
  );
  const t = file ? editor.files.value[file] : undefined;
  return isMap(t)
    ? {
        file: file!,
        params: (t.params ?? {}) as Record<string, RawMap>,
        widget: (t.widget ?? {}) as RawMap,
        description: t.description as string | undefined,
      }
    : undefined;
});

const type = computed(() => {
  const v = target.value?.value;
  if (!v) return undefined;
  if (typeof v.type === 'string') return v.type;
  return typeof template.value?.widget.type === 'string' ? template.value.widget.type : undefined;
});
const spec = computed(() =>
  type.value ? (WIDGETS as Record<string, WidgetSpec>)[type.value] : undefined,
);

const shared = computed(() => {
  const loc = target.value?.loc;
  if (!loc || loc.file === editor.dashboardFile.value) return undefined;
  return { file: loc.file, usedBy: editor.usedBy(loc.file) };
});
const readonly = computed(() => (target.value ? !editor.editable(target.value.loc.file) : false));

const set = (key: string, value: unknown) => {
  if (target.value) void editor.setKey(target.value.key, key, value);
};
const setWith = (name: string, value: unknown) => {
  const given = { ...(target.value?.value.with as RawMap | undefined) };
  if (value === undefined || value === '') delete given[name];
  else given[name] = value;
  set('with', Object.keys(given).length ? given : undefined);
};
const setBind = (slot: string, value: unknown) => {
  const bind = { ...(target.value?.value.bind as RawMap | undefined) };
  if (value === undefined) delete bind[slot];
  else bind[slot] = value;
  set('bind', Object.keys(bind).length ? bind : undefined);
};

// ---------- Layout ----------

const bp = computed(() => editor.breakpoint.value);
/** The cell for the canvas's size as written (phones only use their own). */
const cell = computed(() => {
  const at = target.value?.value.at;
  if (bp.value === 'phone') return isMap(at) ? at.phone : undefined;
  return pickBreakpoint(at as never, bp.value) as unknown;
});
const own = computed(() => {
  const at = target.value?.value.at;
  return isMap(at) ? at[bp.value] !== undefined : bp.value !== 'phone' && at !== undefined;
});
function setCell(index: number, value: number) {
  const current = Array.isArray(cell.value)
    ? [...(cell.value as number[])]
    : [1, 1, spec.value?.size[0] ?? 2, spec.value?.size[1] ?? 1];
  current[index] = Math.max(1, Math.round(value) || 1);
  if (target.value) void editor.place(target.value.key, current as never, bp.value);
}
function setHidden(hidden: boolean) {
  const at = target.value?.value.at;
  const perBp: RawMap = isMap(at) ? { ...at } : at === undefined ? {} : { tablet: at };
  if (hidden) perBp[bp.value] = false;
  else delete perBp[bp.value];
  const keys = Object.keys(perBp);
  set(
    'at',
    keys.length === 0
      ? undefined
      : keys.length === 1 && keys[0] === 'tablet'
        ? perBp.tablet
        : perBp,
  );
}
/** Back to flowing in order (phones) or the larger size's place. */
function clearCell() {
  const at = target.value?.value.at;
  if (!isMap(at)) return set('at', bp.value === 'tablet' ? undefined : at);
  const next = { ...at };
  delete next[bp.value];
  const keys = Object.keys(next);
  set(
    'at',
    keys.length === 0 ? undefined : keys.length === 1 && keys[0] === 'tablet' ? next.tablet : next,
  );
}

const typeProps = computed(() => spec.value?.props ?? {});
const widgetEntity = computed(() =>
  typeof target.value?.value.entity === 'string' ? target.value.value.entity : undefined,
);
const COMMON = ['title', 'subtitle', 'icon', 'color'];
const BEHAVIOUR = ['tap', 'confirm', 'lock', 'visibility', 'disabled'];
const ADVANCED = ['background', 'style', 'class', 'tokens', 'id', 'size'];

/** In a template file: its name, and the dashboards using it. */
const templateFile = computed(() => {
  const file = target.value?.loc.file;
  const m = file?.match(/^templates\/([^/]+)\.ya?ml$/);
  return m ? { file: file!, name: m[1]!, usedBy: editor.templateUsers(m[1]!) } : undefined;
});
const selectTemplate = (file: string, path: (string | number)[] = []) =>
  (editor.selected.value = locKey({ file, path }));

const templateShape = TemplateFile.shape;
const pageShape = Page.shape;
const standbyShape = Standby.shape;
const lockShape = Lock.shape;
</script>

<template>
  <div v-if="target" class="space-y-4 p-4 text-sm">
    <!-- Header -->
    <div>
      <div class="flex items-center justify-between gap-2">
        <h2 class="text-base font-semibold">
          <template v-if="target.what === 'widget'">
            {{ template ? `Template: ${target.value.use}` : humanize(type ?? 'Widget') }}
          </template>
          <template v-else-if="target.what === 'page'"
            >Page: {{ target.value.title ?? target.value.id }}</template
          >
          <template v-else-if="target.what === 'template'"
            >Template: {{ templateFile?.name }}</template
          >
          <template v-else-if="target.what === 'standby'">Standby screen</template>
          <template v-else>Lock screen</template>
        </h2>
        <button
          v-if="editor.selected.value"
          type="button"
          class="text-xs text-ink-400 hover:text-ink-100"
          @click="editor.selected.value = undefined"
        >
          Done
        </button>
      </div>
      <p
        v-if="target.what === 'widget' && (template?.description ?? spec?.description)"
        class="ed-hint"
      >
        {{ template?.description ?? spec?.description }}
      </p>
      <div v-if="template" class="mt-2">
        <button type="button" class="ed-btn small" @click="selectTemplate(template.file)">
          Edit the template
        </button>
      </div>
      <div v-if="templateFile && target.what === 'widget'" class="mt-2">
        <button type="button" class="ed-btn small" @click="selectTemplate(templateFile.file)">
          ← Template settings
        </button>
      </div>
      <p
        v-if="templateFile"
        class="mt-2 rounded-lg border border-pending/40 bg-pending/10 px-2.5 py-1.5 text-xs"
      >
        <template v-if="templateFile.usedBy.length"
          >Used by {{ templateFile.usedBy.join(', ') }}: changes show on every widget that uses
          it.</template
        >
        <template v-else>No dashboard uses this template yet.</template>
      </p>
      <p
        v-else-if="shared"
        class="mt-2 rounded-lg border border-pending/40 bg-pending/10 px-2.5 py-1.5 text-xs"
      >
        From <span class="font-mono">{{ shared.file }}</span>
        <template v-if="shared.usedBy.length">, shared with {{ shared.usedBy.join(', ') }}</template
        >.
      </p>
      <p
        v-if="readonly"
        class="mt-2 rounded-lg border border-live/40 bg-live/10 px-2.5 py-1.5 text-xs"
      >
        This file says <span class="font-mono">editor: false</span>; change it in a text editor.
      </p>
    </div>

    <!-- Item actions -->
    <div
      v-if="(target.what === 'widget' || target.what === 'page') && !templateFile"
      class="flex flex-wrap gap-1.5"
    >
      <button
        type="button"
        class="ed-btn small"
        title="Move earlier"
        @click="editor.reorder(target.key, -1)"
      >
        ↑
      </button>
      <button
        type="button"
        class="ed-btn small"
        title="Move later"
        @click="editor.reorder(target.key, 1)"
      >
        ↓
      </button>
      <button type="button" class="ed-btn small" @click="editor.duplicate(target.key)">
        Duplicate
      </button>
      <button type="button" class="ed-btn small danger" @click="editor.remove(target.key)">
        Delete
      </button>
    </div>

    <fieldset :disabled="readonly" class="space-y-4">
      <div>
        <span class="ed-label">Notes</span>
        <TextInput
          :model-value="target.value.notes"
          name="notes"
          multiline
          @update:model-value="set('notes', $event)"
        />
      </div>

      <!-- ---------- A widget ---------- -->
      <template v-if="target.what === 'widget'">
        <div v-if="template" class="space-y-3">
          <div v-for="(param, name) in template.params" :key="name">
            <span class="ed-label"
              >{{ humanize(String(name))
              }}<span v-if="param.required" class="text-live"> *</span></span
            >
            <TextInput
              :model-value="(target.value.with as Record<string, unknown> | undefined)?.[name]"
              :name="String(name)"
              @update:model-value="setWith(String(name), $event)"
            />
            <p class="ed-hint">
              {{ param.description
              }}<template v-if="param.default !== undefined">
                Default: {{ param.default }}</template
              >
            </p>
          </div>
        </div>

        <details class="ed-section" open>
          <summary>Layout · {{ bp }}</summary>
          <div v-if="cell === false" class="space-y-2">
            <p class="ed-hint">Hidden on {{ bp }}.</p>
            <button type="button" class="ed-btn small" @click="setHidden(false)">
              Show on {{ bp }}
            </button>
          </div>
          <div v-else class="space-y-2">
            <div class="grid grid-cols-4 gap-1.5">
              <label v-for="(label, i) in ['Column', 'Row', 'Width', 'Height']" :key="label">
                <span class="ed-label">{{ label }}</span>
                <input
                  type="number"
                  min="1"
                  class="ed-input"
                  :value="Array.isArray(cell) ? (cell as number[])[i] : ''"
                  :placeholder="i < 2 ? 'auto' : String(spec?.size[i - 2] ?? '')"
                  @change="setCell(i, Number(($event.target as HTMLInputElement).value))"
                />
              </label>
            </div>
            <p class="ed-hint">
              <template v-if="!Array.isArray(cell)"
                >Placed in order{{ bp === 'phone' ? ' (phones flow down 4 columns)' : '' }}. Drag it
                on the canvas to place it.</template
              >
              <template v-else-if="!own"
                >Borrowed from a larger size; changing it here gives {{ bp }} its own
                place.</template
              >
            </p>
            <div class="flex gap-1.5">
              <button type="button" class="ed-btn small" @click="setHidden(true)">
                Hide on {{ bp }}
              </button>
              <button v-if="own" type="button" class="ed-btn small" @click="clearCell">
                {{
                  bp === 'tablet'
                    ? 'Place in order'
                    : `Use ${bp === 'phone' ? 'flow' : 'tablet'} layout`
                }}
              </button>
            </div>
          </div>
        </details>

        <details v-if="spec && Object.keys(spec.slots).length" class="ed-section" open>
          <summary>Entities</summary>
          <div class="space-y-3">
            <div>
              <span class="ed-label">Entity</span>
              <EntityField
                :model-value="target.value.entity"
                @update:model-value="set('entity', $event)"
              />
              <p class="ed-hint">
                Fills
                {{
                  Object.entries(spec.slots)
                    .filter(([, s]) => s.fromEntity)
                    .map(([n]) => n)
                    .join(', ') || 'no slots'
                }}
                unless bound below.
              </p>
            </div>
            <div v-for="(slot, name) in spec.slots" :key="name">
              <span class="ed-label"
                >{{ humanize(String(name)) }}
                <span class="font-normal text-ink-400"
                  >({{ slot.capabilities.join(', ') || 'any' }})</span
                ></span
              >
              <EntityField
                :model-value="(target.value.bind as Record<string, unknown> | undefined)?.[name]"
                :capabilities="slot.capabilities"
                :placeholder="slot.fromEntity ? 'the widget’s entity' : 'not bound'"
                @update:model-value="setBind(String(name), $event)"
              />
              <p class="ed-hint">{{ slot.description }}</p>
            </div>
          </div>
        </details>

        <details class="ed-section" open>
          <summary>Look</summary>
          <SchemaForm :shape="widgetBase" :value="target.value" :only="COMMON" @set="set" />
        </details>

        <details
          v-if="Object.keys(typeProps).filter((k) => k !== 'widgets').length"
          class="ed-section"
          open
        >
          <summary>{{ humanize(type ?? '') }}</summary>
          <SchemaForm
            :shape="typeProps"
            :value="target.value"
            :skip="['widgets']"
            :default-entity="widgetEntity"
            @set="set"
          />
        </details>

        <details class="ed-section">
          <summary>Behaviour</summary>
          <SchemaForm
            :shape="widgetBase"
            :value="target.value"
            :only="BEHAVIOUR"
            :default-entity="widgetEntity"
            @set="set"
          />
        </details>

        <details class="ed-section">
          <summary>Advanced</summary>
          <SchemaForm :shape="widgetBase" :value="target.value" :only="ADVANCED" @set="set" />
        </details>
      </template>

      <!-- ---------- A template file ---------- -->
      <template v-else-if="target.what === 'template'">
        <SchemaForm
          :shape="templateShape"
          :value="target.value"
          :only="['description']"
          @set="set"
        />
        <div>
          <span class="ed-label">Parameters</span>
          <ParamsField
            :model-value="target.value.params"
            @update:model-value="set('params', $event)"
          />
          <p class="ed-hint">
            What each use of it fills in. Write <span class="font-mono">${name}</span> anywhere in
            its widget to use one.
          </p>
        </div>
        <button
          type="button"
          class="ed-btn small"
          @click="selectTemplate(target.loc.file, ['widget'])"
        >
          Edit its widget
        </button>
      </template>

      <!-- ---------- A page ---------- -->
      <SchemaForm
        v-else-if="target.what === 'page'"
        :shape="pageShape"
        :value="target.value"
        :skip="['widgets', 'notes', 'editor']"
        :hints="{ nav: 'Show it in the navigation rail. Hidden pages open from a button.' }"
        @set="set"
      />

      <!-- ---------- Standby / lock ---------- -->
      <template v-else-if="target.what === 'standby'">
        <p
          v-if="
            !isMap(editor.files.value[editor.dashboardFile.value]) ||
            !('standby' in (editor.files.value[editor.dashboardFile.value] as object))
          "
          class="ed-hint"
        >
          This dashboard has no standby screen yet; setting anything here adds one.
        </p>
        <SchemaForm
          :shape="standbyShape"
          :value="target.value"
          :skip="['widgets', 'notes']"
          @set="set"
        />
      </template>
      <template v-else>
        <SchemaForm
          :shape="lockShape"
          :value="target.value"
          :skip="['notes']"
          :hints="{ pin: '4 to 8 digits. Checked by the server; panels never see it.' }"
          @set="set"
        />
      </template>

      <details class="ed-section">
        <summary>YAML</summary>
        <YamlField
          :model-value="target.value"
          :file="target.loc.file"
          @update:model-value="(v) => v !== undefined && editor.replace(target!.key, v as never)"
        />
        <p class="ed-hint">
          Everything above, as it will be written. Ctrl+Enter or click away to apply.
        </p>
      </details>
    </fieldset>
  </div>
</template>
