/** Evaluating config values in the editor's property sheet, against live state. */
import { computed } from 'vue';
import { refResolver, type WidgetScope } from '@enlighten/core/dashboard';
import { viewOf } from '../dashboard/runtime.ts';
import type { Editor } from './store.ts';

export function useScope(editor: Editor) {
  return computed<WidgetScope>(() => {
    const refs = editor.dashboard.value?.refs;
    const resolve = refs ? refResolver(refs) : () => undefined;
    return { entity: (ref) => viewOf(resolve(ref)), self: null, slots: {}, onError: () => {} };
  });
}

/** A value for showing: text, or JSON for anything else. */
export function show(value: unknown): string {
  if (value === undefined) return '—';
  if (typeof value === 'string') return value === '' ? '""' : value;
  return JSON.stringify(value);
}
