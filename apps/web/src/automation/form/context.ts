/**
 * What every part of the automation forms needs: the entities to pick from, the problems by
 * card, and a signal to fold every card. Also stands in for the dashboard editor's store, so its
 * entity picker, text fields and Companion-module action form work here unchanged.
 */
import { computed, inject, provide, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import { parseEntityId } from '@enlighten/core';
import type { RefTable } from '@enlighten/core/dashboard';
import type { EntityInfo } from '../../editor/api.ts';
import { EDITOR } from '../../editor/context.ts';
import type { Editor } from '../../editor/store.ts';
import type { RefInfo } from '../api.ts';
import { cardOf, pathKey, type Path, type Problem, type RoutineKind } from './model.ts';

export interface FormContext {
  file: string;
  kind: RoutineKind;
  refs: Ref<RefInfo[]>;
  entities: Ref<EntityInfo[]>;
  /** Problems by the card they show on. */
  problemsAt(path: Path): Problem[];
  /** Incremented to fold (`open: false`) or unfold every card. */
  fold: Ref<{ open: boolean; n: number }>;
  /** Help topics for manual steps. */
  helpTopics: Ref<{ id: string; title: string }[]>;
  /** How references resolve: every alias and device name. */
  table: ComputedRef<RefTable>;
}

const FORM: InjectionKey<FormContext> = Symbol('automation-form');

export function useForm(): FormContext {
  const form = inject(FORM);
  if (!form) throw new Error('Automation form component outside the form');
  return form;
}

/** A reference table built from what the automation editor's refs resolve to. */
function refTable(refs: RefInfo[]): RefTable {
  const aliases: Record<string, string> = {};
  const devices: Record<string, string> = {};
  for (const r of refs) {
    const parts = r.ref.split('/');
    if (parts.length === 1) aliases[r.ref] = r.id;
    else if (parts.length === 2) {
      const device = parseEntityId(r.id)?.device;
      if (device) devices[parts[0]!] = device;
    }
  }
  return { site: '', room: '', aliases, devices };
}

export function provideForm(options: {
  file: string;
  kind: RoutineKind;
  refs: Ref<RefInfo[]>;
  entities: Ref<EntityInfo[]>;
  problems: ComputedRef<Problem[]>;
  listFile: ComputedRef<boolean>;
  helpTopics: Ref<{ id: string; title: string }[]>;
  /** The config folder's aliases and device names, when known. */
  names: Ref<{ aliases: Record<string, string>; devices: Record<string, string> } | undefined>;
}): FormContext {
  const table = computed<RefTable>(() => {
    const own = refTable(options.refs.value);
    const names = options.names.value;
    return names
      ? {
          ...own,
          aliases: { ...own.aliases, ...names.aliases },
          devices: { ...own.devices, ...names.devices },
        }
      : own;
  });
  const byCard = computed(() => {
    const map = new Map<string, Problem[]>();
    for (const p of options.problems.value) {
      if (!p.path) continue;
      const key = pathKey(cardOf(p.path, options.listFile.value));
      map.set(key, [...(map.get(key) ?? []), p]);
    }
    return map;
  });
  const form: FormContext = {
    file: options.file,
    kind: options.kind,
    refs: options.refs,
    entities: options.entities,
    problemsAt: (path) => byCard.value.get(pathKey(path)) ?? [],
    fold: ref({ open: true, n: 0 }),
    helpTopics: options.helpTopics,
    table,
  };
  provide(FORM, form);

  // The parts of the dashboard editor's store its fields read.
  const dashboard = computed(() => ({
    refs: table.value,
    theme: { tokens: {} },
    tokens: {},
    pages: [],
  }));
  provide(EDITOR, {
    dashboard,
    entities: options.entities,
    workspace: ref(undefined),
  } as unknown as Editor);
  return form;
}
