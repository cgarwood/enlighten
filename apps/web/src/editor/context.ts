/** The editor store, for the editor's components. */
import { inject, type InjectionKey } from 'vue';
import type { Editor } from './store.ts';

export const EDITOR: InjectionKey<Editor> = Symbol('editor');

export function useEditor(): Editor {
  const editor = inject(EDITOR);
  if (!editor) throw new Error('Editor component outside the editor');
  return editor;
}
