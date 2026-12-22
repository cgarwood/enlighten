<script setup lang="ts">
/** A text editor for YAML (CodeMirror), with problems marked on their lines and suggestions. */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { autocompletion, type CompletionContext } from '@codemirror/autocomplete';
import { indentWithTab } from '@codemirror/commands';
import { yaml } from '@codemirror/lang-yaml';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { lintGutter, setDiagnostics } from '@codemirror/lint';
import { EditorView, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { basicSetup } from 'codemirror';
import type { Issue } from '@enlighten/core/dashboard';
import type { RefInfo } from './api.ts';
import { moduleActions, moduleOptions } from '../lib/moduleActions.ts';
import { suggest } from './complete.ts';
import { modulePlace, placeStep, suggestActions, suggestOptions } from './moduleSteps.ts';

const props = defineProps<{ label: string; issues: Issue[]; refs: RefInfo[] }>();
const emit = defineEmits<{ change: [text: string] }>();
const host = ref<HTMLElement>();
let view: EditorView | undefined;
/** Set while the page, not the person, changes the text. */
let quiet = false;

const theme = EditorView.theme(
  {
    '&': { height: '100%', fontSize: '14px', backgroundColor: 'var(--color-ink-950)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'ui-monospace, Consolas, monospace', lineHeight: '1.6' },
    '.cm-content': { caretColor: 'var(--color-ink-100)' },
    '.cm-cursor': { borderLeftColor: 'var(--color-ink-100)' },
    '.cm-gutters': {
      backgroundColor: 'var(--color-ink-900)',
      color: 'var(--color-ink-400)',
      borderRight: '1px solid var(--color-ink-700)',
    },
    '.cm-activeLine': { backgroundColor: 'rgb(255 255 255 / 0.03)' },
    '.cm-activeLineGutter': { backgroundColor: 'var(--color-ink-800)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground':
      { backgroundColor: 'rgb(96 165 250 / 0.25)' },
    '.cm-tooltip, .cm-panels': {
      backgroundColor: 'var(--color-ink-850)',
      color: 'var(--color-ink-100)',
      border: '1px solid var(--color-ink-700)',
    },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      backgroundColor: 'var(--color-ink-700)',
      color: 'var(--color-ink-100)',
    },
    '.cm-completionDetail': { color: 'var(--color-ink-400)', fontStyle: 'normal' },
  },
  { dark: true },
);
const colors = HighlightStyle.define([
  { tag: tags.comment, color: 'var(--color-ink-400)', fontStyle: 'italic' },
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: 'var(--color-accent)' },
  { tag: tags.string, color: '#86efac' },
  { tag: tags.typeName, color: '#c4b5fd' },
  { tag: [tags.punctuation, tags.separator, tags.squareBracket, tags.brace], color: '#a3abbd' },
]);

async function complete(context: CompletionContext) {
  const { doc } = context.state;
  const line = doc.lineAt(context.pos);
  const place = modulePlace(
    doc.toString().split('\n'),
    line.number - 1,
    context.pos - line.from,
    props.refs,
  );
  if (place) {
    if (place.at !== 'action' && !place.action) return null;
    // The module may not be running; then there is nothing to suggest.
    const options = await (
      place.at === 'action'
        ? moduleActions(place.entityId).then((found) => suggestActions(place, found))
        : moduleOptions(place.entityId, place.action!).then((found) => suggestOptions(place, found))
    ).catch(() => []);
    return { from: context.pos - place.typed, options, validFor: /^[\w./-]*$/ };
  }
  const above = doc.sliceString(0, line.from).split('\n').slice(0, -1);
  const found = suggest(line.text.slice(0, context.pos - line.from), above, props.refs);
  if (!found) return null;
  return { from: context.pos - found.typed, options: found.options, validFor: /^[\w./-]*$/ };
}

function mark() {
  if (!view) return;
  const { doc } = view.state;
  const diagnostics = props.issues
    .filter((i) => i.line)
    .map((i) => {
      const line = doc.line(Math.min(i.line!, doc.lines));
      const from = line.from + (line.text.length - line.text.trimStart().length);
      return { from, to: line.to, severity: i.severity, message: i.message };
    })
    .sort((a, b) => a.from - b.from);
  view.dispatch(setDiagnostics(view.state, diagnostics));
}

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    extensions: [
      autocompletion({ override: [complete] }),
      basicSetup,
      keymap.of([indentWithTab]),
      yaml(),
      lintGutter(),
      theme,
      syntaxHighlighting(colors),
      EditorView.contentAttributes.of({ 'aria-label': props.label, spellcheck: 'false' }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !quiet) emit('change', update.state.doc.toString());
      }),
    ],
  });
});
onBeforeUnmount(() => view?.destroy());
watch(() => props.issues, mark);

defineExpose({
  /** Replace the text, as one step that can be undone. Doesn't emit `change`. */
  setText(text: string) {
    if (!view || view.state.doc.toString() === text) return;
    quiet = true;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    quiet = false;
  },
  /** Add a step near the cursor. Returns false if the file has no list of steps. */
  addStep(step: string): boolean {
    if (!view) return false;
    const { doc, selection } = view.state;
    const lines = doc.toString().split('\n');
    const spot = placeStep(lines, doc.lineAt(selection.main.head).number - 1, step);
    if (!spot) return false;
    const atEnd = spot.line >= doc.lines;
    const from = atEnd ? doc.length : doc.line(spot.line + 1).from;
    const insert = atEnd && doc.length > 0 && lines.at(-1) !== '' ? `\n${spot.text}` : spot.text;
    const changes = [{ from, insert }];
    if (spot.replace !== undefined) {
      const line = doc.line(spot.line);
      changes.unshift({ from: line.from, to: line.to, insert: spot.replace } as never);
    }
    view.dispatch({ changes, scrollIntoView: true });
    view.focus();
    return true;
  },
  goTo(line: number) {
    if (!view) return;
    const { from } = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
    view.dispatch({
      selection: { anchor: from },
      effects: EditorView.scrollIntoView(from, { y: 'center' }),
    });
    view.focus();
  },
});
</script>

<template>
  <div ref="host" class="h-full min-h-0 overflow-hidden" />
</template>
