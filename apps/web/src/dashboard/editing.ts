/**
 * What the dashboard renderer needs from the visual editor while it edits: which widget is
 * selected, and where to send selections, moves and resizes. Absent on panels, where widgets
 * are live controls; present in the editor's canvas, where they are inert and draggable.
 */
import { inject, type InjectionKey } from 'vue';
import type { Breakpoint, Cell, WidgetConfig } from '@enlighten/core/dashboard';

export interface EditBridge {
  /** A stable key for a rendered widget (its place in the files), or undefined if it can't be edited. */
  keyOf(widget: WidgetConfig): string | undefined;
  /** The selected widget's key. */
  selected(): string | undefined;
  select(key: string | undefined): void;
  /** Put a widget at a cell, for the breakpoint the canvas shows. */
  place(key: string, cell: Cell, breakpoint: Breakpoint): void;
  /** The widget's key can't be edited (a file with `editor: false`). */
  readonly(key: string): boolean;
}

export const EDIT_BRIDGE: InjectionKey<EditBridge> = Symbol('edit-bridge');

export function useEditBridge(): EditBridge | undefined {
  return inject(EDIT_BRIDGE, undefined);
}
