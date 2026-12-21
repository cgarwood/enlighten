/**
 * What the dashboard renderer needs from the visual editor while it edits: which widget is
 * selected, and where to send selections, moves and resizes. Absent on panels, where widgets
 * are live controls; present in the editor's canvas, where they are inert and draggable.
 */
import { inject, type InjectionKey } from 'vue';
import type { Breakpoint, Cell } from '@enlighten/core/dashboard';

/** Where a dragged widget lands in a grid: a cell, and its place in the list for flowing grids. */
export interface Spot {
  cell: Cell;
  index: number;
}

export interface EditBridge {
  /** A stable key for a rendered widget or page (its place in the files), or undefined. */
  keyOf(node: object): string | undefined;
  /** The selected widget's key. */
  selected(): string | undefined;
  select(key: string | undefined): void;
  /** Put a widget at a cell, for the breakpoint the canvas shows. */
  place(key: string, cell: Cell, breakpoint: Breakpoint): void;
  /** Move a widget into another page or group (by its key). */
  move(key: string, container: string, spot: Spot, breakpoint: Breakpoint): void;
  /** The size a widget takes when moved to another grid: as written, else its type's. */
  sizeOf(key: string): [number, number] | undefined;
  /** The widget's key can't be edited (a file with `editor: false`). */
  readonly(key: string): boolean;
  /** Widgets placed over each other at the canvas's size, as `title` of the others. */
  overlaps(key: string): string[] | undefined;
}

export const EDIT_BRIDGE: InjectionKey<EditBridge> = Symbol('edit-bridge');

export function useEditBridge(): EditBridge | undefined {
  return inject(EDIT_BRIDGE, undefined);
}

/** A grid on the editor's canvas that something can be dropped into. */
export interface DropTarget {
  el: HTMLElement;
  /** The page's or group's key. */
  container(): string | undefined;
  /** Show where a `size` widget would land for a pointer at (x, y), and return the spot. */
  preview(x: number, y: number, size: [number, number]): Spot | undefined;
  clear(): void;
}

const targets = new Set<DropTarget>();
export const addDropTarget = (target: DropTarget) => targets.add(target);
export const removeDropTarget = (target: DropTarget) => targets.delete(target);

/** The innermost grid under a point, leaving out any inside `exclude` (the widget dragged). */
export function dropTargetAt(x: number, y: number, exclude?: Element): DropTarget | undefined {
  // By geometry: widgets on the canvas don't take pointer events, so hit-testing misses grids.
  const under = [...targets].filter((target) => {
    if (!target.el?.isConnected || exclude?.contains(target.el)) return false;
    const r = target.el.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  });
  return under.find((t) => !under.some((o) => o !== t && t.el.contains(o.el)));
}
