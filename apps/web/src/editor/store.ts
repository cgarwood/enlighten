/**
 * The visual editor's state for one dashboard: the files from the server, the draft on top of
 * them, undo, the selection, and the dashboard resolved from the draft for the canvas.
 *
 * Every change goes through {@link Editor.edit}, which copies the file it touches into the draft
 * (remembering the file's hash, so publishing can tell if it changed on disk meanwhile), and
 * first asks whether a shared file (one another dashboard includes) should change for every
 * dashboard or be copied into this one. The draft is saved to the server shortly after each
 * change.
 */
import { computed, ref, shallowRef, toRaw, watch, type Ref } from 'vue';
import {
  WIDGETS,
  expandIncludes,
  includedBy,
  includePath,
  isInclude,
  moveIncludes,
  resolveDashboards,
  valueAt,
  type Breakpoint,
  type Cell,
  type DashboardSources,
  type FileLocation,
  type HelpTopic,
  type Issue,
  type Loaded,
  type RawValue,
  type ResolvedDashboard,
  type SourceMap,
  type WidgetSpec,
} from '@enlighten/core/dashboard';
import { editorApi, type DraftFile, type EntityInfo, type Workspace } from './api.ts';

export type Loc = FileLocation;
type Path = (string | number)[];
type RawMap = Record<string, RawValue>;

export const locKey = (loc: { file: string; path: Path }) => `${loc.file}#${loc.path.join('/')}`;
export function parseKey(key: string): { file: string; path: Path } {
  const hash = key.lastIndexOf('#');
  const rest = key.slice(hash + 1);
  return {
    file: key.slice(0, hash),
    path: rest === '' ? [] : rest.split('/').map((p) => (/^\d+$/.test(p) ? Number(p) : p)),
  };
}

const isMap = (value: unknown): value is RawMap =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !isInclude(value);
const clone = <T>(value: T): T => structuredClone(value);

export type Screen = 'page' | 'standby' | 'lock';

export interface SharedQuestion {
  file: string;
  usedBy: string[];
  answer(choice: 'here' | 'everywhere' | 'cancel'): void;
}

export interface Notice {
  kind: 'info' | 'error';
  text: string;
}

/** Device frames the canvas shows, in CSS px. */
export const FRAMES: Record<Breakpoint, { width: number; height: number; label: string }> = {
  phone: { width: 390, height: 844, label: 'Phone' },
  tablet: { width: 1180, height: 820, label: 'Tablet' },
  desktop: { width: 1600, height: 960, label: 'Desktop' },
};

export function createEditor(dashboardId: Ref<string>) {
  const workspace = shallowRef<Workspace>();
  const entities = shallowRef<EntityInfo[]>([]);
  const draft = shallowRef<Record<string, DraftFile>>({});
  const loadError = ref<string>();
  const saveState = ref<'saved' | 'pending' | 'saving' | 'error'>('saved');
  const saveError = ref<string>();
  const selected = ref<string>();
  const page = ref<string>();
  const screen = ref<Screen>('page');
  const breakpoint = ref<Breakpoint>('tablet');
  const sharedQuestion = ref<SharedQuestion>();
  const notice = ref<Notice>();
  /** Shared files the admin chose to change everywhere, this session. */
  const everywhere = new Set<string>();

  const undoStack: { draft: Record<string, DraftFile>; selected?: string | undefined }[] = [];
  const redoStack: typeof undoStack = [];
  const undoCount = ref(0);
  const redoCount = ref(0);

  // ---------- Loading ----------

  async function load() {
    loadError.value = undefined;
    try {
      const [ws, saved, list] = await Promise.all([
        editorApi.workspace(),
        editorApi.draft(dashboardId.value),
        editorApi.entities().catch(() => []),
      ]);
      workspace.value = ws;
      draft.value = saved?.files ?? {};
      entities.value = list;
      undoStack.length = 0;
      redoStack.length = 0;
      undoCount.value = 0;
      redoCount.value = 0;
      saveState.value = 'saved';
    } catch (error) {
      loadError.value = error instanceof Error ? error.message : String(error);
    }
  }

  /** The dashboard's own file. */
  const dashboardFile = computed(
    () => workspace.value?.dashboards[dashboardId.value] ?? `${dashboardId.value}/dashboard.yaml`,
  );

  /** Every file as the draft has it: the draft's version, else the server's. */
  const files = computed<Record<string, RawValue | undefined>>(() => {
    const out: Record<string, RawValue | undefined> = {};
    for (const [file, f] of Object.entries(workspace.value?.files ?? {})) {
      if (f.value !== null) out[file] = f.value;
    }
    for (const [file, f] of Object.entries(draft.value)) {
      if (f.value === null) delete out[file];
      else out[file] = f.value;
    }
    return out;
  });

  /** Files changed in the draft that differ from the server's. */
  const changedFiles = computed(() => Object.keys(draft.value));

  /** Files the draft changes whose server copy changed after the draft first touched them. */
  const staleFiles = computed(() =>
    Object.entries(draft.value)
      .filter(([file, f]) => (workspace.value?.files[file]?.hash ?? null) !== f.base)
      .map(([file]) => file),
  );

  /** Dashboard id → its file, including dashboards this draft creates. */
  const dashboardFiles = computed(() => {
    const out = { ...workspace.value?.dashboards };
    if (files.value[dashboardFile.value] !== undefined)
      out[dashboardId.value] = dashboardFile.value;
    return out;
  });

  const titleOf = (id: string) => {
    const value = files.value[dashboardFiles.value[id] ?? ''];
    return isMap(value) && typeof value.title === 'string' ? value.title : id;
  };

  /** Other dashboards that include `file`, by title. */
  function usedBy(file: string): string[] {
    return Object.entries(dashboardFiles.value)
      .filter(([id, own]) => id !== dashboardId.value && own !== file)
      .filter(([, own]) => includedBy(files.value, own).includes(file))
      .map(([id]) => titleOf(id));
  }

  const editable = (file: string) => {
    const ws = workspace.value?.files[file];
    if (ws && !ws.editable) return false;
    const value = files.value[file];
    return !(isMap(value) && value.editor === false);
  };

  // ---------- The dashboard, resolved from the draft ----------

  const resolved = computed(() => {
    const ws = workspace.value;
    if (!ws) return undefined;
    const all = files.value;
    const where = new WeakMap<object, Loc>();
    const record = (copy: object, loc: Loc) => where.set(copy, loc);
    const sources: SourceMap = {
      locate: (node) => {
        const loc = where.get(node);
        return loc ? { file: loc.file } : undefined;
      },
      link: (copy, original) => {
        const loc = where.get(original);
        if (loc && !where.has(copy)) where.set(copy, loc);
      },
    };
    const issues: Issue[] = [];
    const loadOne = (file: string, track: boolean): Loaded => {
      const result = expandIncludes(all, file, track ? record : undefined);
      for (const issue of result.issues) {
        issues.push({ severity: 'error', message: issue.message, file: issue.file });
      }
      return { value: result.value, file };
    };
    const input: DashboardSources = { dashboards: {}, themes: {}, templates: {}, help: {} };
    for (const file of Object.keys(all)) {
      const name = file
        .split('/')
        .pop()!
        .replace(/\.ya?ml$/, '');
      if (/^themes\/[^/]+\.ya?ml$/.test(file)) input.themes[name] = loadOne(file, false);
      else if (/^templates\/[^/]+\.ya?ml$/.test(file)) input.templates[name] = loadOne(file, false);
      else if (/^entities\.ya?ml$/.test(file)) input.entities = loadOne(file, false);
    }
    for (const topic of ws.help) {
      input.help![topic.id] = { ...topic, file: '' } as HelpTopic;
    }
    if (all[dashboardFile.value] !== undefined) {
      input.dashboards[dashboardId.value] = loadOne(dashboardFile.value, true);
    }
    const result = resolveDashboards(input, { ...ws.context, sources });
    return {
      dashboard: result.dashboards[0] as ResolvedDashboard | undefined,
      issues: [...issues, ...result.issues],
      where,
    };
  });

  const dashboard = computed(() => resolved.value?.dashboard);
  const issues = computed(() => resolved.value?.issues ?? []);

  /** Where a rendered (resolved) object came from. */
  const locate = (node: object): Loc | undefined => resolved.value?.where.get(toRaw(node));

  // The page shown: keep it while it exists.
  watch(
    dashboard,
    (d) => {
      if (!d) return;
      if (!page.value || !d.pages.some((p) => p.id === page.value)) page.value = d.home;
    },
    { immediate: true },
  );
  const currentPage = computed(() => dashboard.value?.pages.find((p) => p.id === page.value));
  const pageLoc = computed(() => (currentPage.value ? locate(currentPage.value) : undefined));

  // ---------- Editing ----------

  function snapshot() {
    undoStack.push({ draft: draft.value, selected: selected.value });
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    undoCount.value = undoStack.length;
    redoCount.value = 0;
  }

  function setFile(file: string, value: RawValue | null) {
    const base =
      draft.value[file]?.base !== undefined
        ? draft.value[file]!.base
        : (workspace.value?.files[file]?.hash ?? null);
    const next = { ...draft.value };
    const original = workspace.value?.files[file];
    // Back to what the server has: drop it from the draft.
    if (
      original &&
      value !== null &&
      base === original.hash &&
      JSON.stringify(value) === JSON.stringify(original.value) &&
      original.migration.notes === 0
    ) {
      delete next[file];
    } else if (!original && value === null) {
      delete next[file];
    } else {
      next[file] = { base, value };
    }
    draft.value = next;
    scheduleSave();
  }

  /**
   * The draft with the file at `via` no longer including its shared file: the include replaced by
   * a copy of the file. Returns where `loc` is now.
   */
  function unlink(loc: Loc): Loc {
    const via = loc.via!;
    const parent = clone(files.value[via.file]!);
    const copy = moveIncludes(clone(files.value[loc.file]!), loc.file, via.file);
    if (via.path.length === 0) {
      setFile(via.file, copy);
    } else {
      const holder = valueAt(parent, via.path.slice(0, -1)) as Record<string | number, RawValue>;
      holder[via.path.at(-1)!] = copy;
      setFile(via.file, parent);
    }
    // Keys pointing into the shared file now point into the copy.
    const moved = { file: via.file, path: [...via.path, ...loc.path], via: via.via };
    if (selected.value?.startsWith(`${loc.file}#`)) {
      const old = parseKey(selected.value);
      selected.value = locKey({ file: via.file, path: [...via.path, ...old.path] });
    }
    return moved;
  }

  async function askShared(
    file: string,
    others: string[],
  ): Promise<'here' | 'everywhere' | 'cancel'> {
    return new Promise((resolve) => {
      sharedQuestion.value = {
        file,
        usedBy: others,
        answer: (choice) => {
          sharedQuestion.value = undefined;
          if (choice === 'everywhere') everywhere.add(file);
          resolve(choice);
        },
      };
    });
  }

  /**
   * Change the value at `loc`. `mutate` gets the value there (a copy) and the file's root, and
   * returns a replacement value for `loc`, or nothing to keep its changed copy.
   */
  async function edit(
    loc: Loc,
    mutate: (target: unknown, root: RawValue) => unknown,
  ): Promise<Loc | undefined> {
    let at = loc;
    if (!editable(at.file)) {
      notice.value = {
        kind: 'error',
        text: `${at.file} says "editor: false": edit it in a text editor.`,
      };
      return undefined;
    }
    const others = at.via && !everywhere.has(at.file) ? usedBy(at.file) : [];
    snapshot();
    if (others.length > 0) {
      const choice = await askShared(at.file, others);
      if (choice === 'cancel') {
        undo();
        redoStack.length = 0;
        redoCount.value = 0;
        return undefined;
      }
      if (choice === 'here') at = unlink(at);
    }
    const value = files.value[at.file];
    if (value === undefined) return undefined;
    const root = clone(value);
    if (at.path.length === 0) {
      const out = mutate(root, root);
      setFile(at.file, (out === undefined ? root : out) as RawValue);
      return at;
    }
    const holder = valueAt(root, at.path.slice(0, -1)) as Record<string | number, unknown>;
    if (holder === undefined || holder === null) return undefined;
    const key = at.path.at(-1)!;
    const out = mutate(holder[key], root);
    if (out !== undefined) holder[key] = out;
    setFile(at.file, root);
    return at;
  }

  /** Write `file` whole (a theme, a new dashboard), or remove it with null. */
  function writeFile(file: string, value: RawValue | null) {
    snapshot();
    setFile(file, value);
  }

  function undo() {
    const last = undoStack.pop();
    if (!last) return;
    redoStack.push({ draft: draft.value, selected: selected.value });
    draft.value = last.draft;
    selected.value = last.selected;
    undoCount.value = undoStack.length;
    redoCount.value = redoStack.length;
    scheduleSave();
  }

  function redo() {
    const next = redoStack.pop();
    if (!next) return;
    undoStack.push({ draft: draft.value, selected: selected.value });
    draft.value = next.draft;
    selected.value = next.selected;
    undoCount.value = undoStack.length;
    redoCount.value = redoStack.length;
    scheduleSave();
  }

  // ---------- Saving the draft ----------

  let saveTimer: number | undefined;
  let saving: Promise<void> | undefined;
  function scheduleSave() {
    saveState.value = 'pending';
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void save(), 600);
  }
  async function save(): Promise<void> {
    window.clearTimeout(saveTimer);
    if (saving) await saving;
    if (saveState.value === 'saved') return;
    saveState.value = 'saving';
    const files = draft.value;
    saving = (async () => {
      try {
        if (Object.keys(files).length === 0) await editorApi.discardDraft(dashboardId.value);
        else await editorApi.saveDraft(dashboardId.value, files);
        if (draft.value === files) saveState.value = 'saved';
        saveError.value = undefined;
      } catch (error) {
        saveState.value = 'error';
        saveError.value = error instanceof Error ? error.message : String(error);
      }
    })();
    await saving;
    saving = undefined;
  }

  async function discard() {
    window.clearTimeout(saveTimer);
    await editorApi.discardDraft(dashboardId.value);
    everywhere.clear();
    await load();
  }

  // ---------- Selection ----------

  /** The selected thing's location and current raw value. */
  const selection = computed(() => {
    if (!selected.value) return undefined;
    const loc = parseKey(selected.value);
    const value = valueAt(files.value[loc.file], loc.path);
    if (value === undefined) return undefined;
    return { key: selected.value, loc, value };
  });

  /** Every rendered page's and widget's location, with the include it came through. */
  const locs = computed(() => {
    const out = new Map<string, Loc>();
    const add = (node: object) => {
      const loc = locate(node);
      if (loc) out.set(locKey(loc), loc);
    };
    const visit = (widgets: unknown) => {
      for (const widget of (widgets as object[] | undefined) ?? []) {
        add(widget);
        visit((widget as { widgets?: unknown }).widgets);
      }
    };
    for (const p of dashboard.value?.pages ?? []) {
      add(p);
      visit(p.widgets);
    }
    visit(dashboard.value?.standby?.widgets);
    return out;
  });

  /** A location for a key, keeping the include it came through when known. */
  const locOf = (key: string): Loc => locs.value.get(key) ?? parseKey(key);

  // ---------- Layout helpers ----------

  /** The cell a widget has at `bp` as written, or undefined. */
  function setAt(widget: RawMap, bp: Breakpoint, cell: Cell) {
    const at = widget.at;
    const perBp = isMap(at) && ['phone', 'tablet', 'desktop'].some((k) => k in at);
    const value = [...cell] as RawValue;
    if (bp === 'tablet') {
      if (perBp) (at as RawMap).tablet = value;
      else widget.at = value;
    } else if (perBp) {
      (at as RawMap)[bp] = value;
    } else if (at === undefined) {
      widget.at = { [bp]: value };
    } else {
      widget.at = { tablet: at, [bp]: value };
    }
    // `{ tablet: x }` alone is the same as `x`.
    if (isMap(widget.at) && Object.keys(widget.at).length === 1 && 'tablet' in widget.at) {
      widget.at = widget.at.tablet!;
    }
  }

  /** Put a widget at a cell. */
  async function place(key: string, cell: Cell, bp: Breakpoint) {
    await edit(locOf(key), (target) => {
      if (isMap(target)) setAt(target, bp, cell);
    });
  }

  /** A free spot of `w`×`h` in a list of widgets as written, scanning rows top to bottom. */
  function freeCell(widgets: RawValue[], columns: number, w: number, h: number): Cell {
    const taken = new Set<string>();
    for (const widget of widgets) {
      if (!isMap(widget)) continue;
      let at = widget.at as RawValue;
      if (isMap(at)) at = (at.tablet ?? at.desktop ?? at.phone) as RawValue;
      if (!Array.isArray(at) || at.length !== 4) continue;
      const [x, y, cw, ch] = at as number[];
      for (let i = 0; i < cw!; i++) for (let j = 0; j < ch!; j++) taken.add(`${x! + i},${y! + j}`);
    }
    const width = Math.min(w, columns);
    for (let y = 1; y < 200; y++) {
      for (let x = 1; x + width - 1 <= columns; x++) {
        let free = true;
        for (let i = 0; i < width && free; i++) {
          for (let j = 0; j < h && free; j++) if (taken.has(`${x + i},${y + j}`)) free = false;
        }
        if (free) return [x, y, width, h];
      }
    }
    return [1, 1, width, h];
  }

  /** A per-breakpoint number as tablets see it (`4`, or `{ tablet: 4 }`), else `fallback`. */
  const tabletNumber = (value: RawValue | undefined, fallback: number) => {
    const v = isMap(value) ? (value.tablet ?? value.desktop) : value;
    return typeof v === 'number' ? v : fallback;
  };

  /** Add a widget (or template use) to a page or group, at a free spot, and select it. */
  async function addWidget(container: Loc, widget: RawMap) {
    // A template's size is its widget type's.
    let type = widget.type;
    if (typeof widget.use === 'string') {
      const template =
        files.value[`templates/${widget.use}.yaml`] ?? files.value[`templates/${widget.use}.yml`];
      type = isMap(template) && isMap(template.widget) ? template.widget.type : undefined;
    }
    const spec =
      typeof type === 'string' ? (WIDGETS as Record<string, WidgetSpec>)[type] : undefined;
    const [w, size] = spec?.size ?? [2, 2];
    let index = -1;
    const at = await edit(container, (target) => {
      if (!isMap(target)) return;
      const list = (Array.isArray(target.widgets) ? target.widgets : []) as RawValue[];
      const isPage = container.path.at(-2) === 'pages' || 'id' in target;
      const columns = tabletNumber(target.columns, isPage ? 12 : 1);
      // Not taller than a page whose rows are fixed.
      const rows = tabletNumber(target.rows, 0);
      const h = rows > 0 ? Math.min(size, rows) : size;
      const item = { ...widget };
      if (columns > 1 || isPage) item.at = freeCell(list, columns, w, h);
      list.push(item);
      target.widgets = list;
      index = list.length - 1;
    });
    if (at && index >= 0) {
      selected.value = locKey({ file: at.file, path: [...at.path, 'widgets', index] });
    }
  }

  /** Remove the widget or page at `key`. */
  async function remove(key: string) {
    const loc = locOf(key);
    const list = loc.path.slice(0, -1);
    const index = loc.path.at(-1);
    if (loc.path.length === 0 && loc.via) {
      // An included item is removed where it is included, not from its own file.
      const via = loc.via;
      const at = via.path.at(-1);
      if (typeof at !== 'number') return;
      await edit({ file: via.file, path: via.path.slice(0, -1), via: via.via }, (l) => {
        if (Array.isArray(l)) l.splice(at, 1);
      });
    } else {
      if (typeof index !== 'number') return;
      await edit({ file: loc.file, path: list, via: loc.via }, (l) => {
        if (Array.isArray(l)) l.splice(index, 1);
      });
    }
    if (selected.value === key) selected.value = undefined;
  }

  /** Where a list item is written: an included item is written where it is included. */
  const itemLoc = (loc: Loc): Loc =>
    loc.path.length === 0 && loc.via
      ? { file: loc.via.file, path: loc.via.path, via: loc.via.via }
      : loc;

  /** Move a list item (widget or page) up or down its list. */
  async function reorder(key: string, delta: number) {
    const loc = itemLoc(locOf(key));
    const index = loc.path.at(-1);
    if (typeof index !== 'number') return;
    let newIndex = index;
    await edit({ file: loc.file, path: loc.path.slice(0, -1), via: loc.via }, (l) => {
      if (!Array.isArray(l)) return;
      newIndex = Math.min(Math.max(0, index + delta), l.length - 1);
      const [item] = l.splice(index, 1);
      l.splice(newIndex, 0, item);
    });
    selected.value = locKey({ file: loc.file, path: [...loc.path.slice(0, -1), newIndex] });
  }

  async function duplicate(key: string) {
    const original = locOf(key);
    const loc = itemLoc(original);
    const index = loc.path.at(-1);
    if (typeof index !== 'number') return;
    await edit({ file: loc.file, path: loc.path.slice(0, -1), via: loc.via }, (l) => {
      if (!Array.isArray(l)) return;
      // A copy of an included item is a copy of what it includes, not a second include.
      const copy = isInclude(l[index])
        ? moveIncludes(clone(files.value[original.file]!), original.file, loc.file)
        : (clone(l[index]) as RawValue);
      if (isMap(copy)) {
        const id = copy.id;
        delete copy.id;
        if (loc.path.at(-2) === 'pages') {
          copy.id = `${String(id ?? 'page')}-copy`;
          copy.title = `${String(copy.title ?? 'Page')} (copy)`;
        }
      }
      l.splice(index + 1, 0, copy);
    });
    selected.value = locKey({ file: loc.file, path: [...loc.path.slice(0, -1), index + 1] });
  }

  /** Set one key of the selected object (undefined removes it). */
  async function setKey(key: string, name: string, value: unknown) {
    await edit(locOf(key), (target) => {
      // A screen that isn't there yet (standby, lock) is made by its first setting.
      const object: RawMap = isMap(target) ? target : {};
      if (value === undefined || value === '') delete object[name];
      else object[name] = value as RawValue;
      return object;
    });
  }

  /** Replace the object at `key` whole (the YAML box). */
  async function replace(key: string, value: RawValue) {
    await edit(locOf(key), () => value);
  }

  /**
   * Move a widget or page into its own file under `shared/`, included where it was, so other
   * dashboards can include it too.
   */
  async function makeShared(key: string, name: string): Promise<string | undefined> {
    const loc = itemLoc(locOf(key));
    if (typeof loc.path.at(-1) !== 'number') return undefined;
    const file = `shared/${name}.yaml`;
    if (files.value[file] !== undefined) {
      notice.value = { kind: 'error', text: `${file} already exists; choose another name.` };
      return undefined;
    }
    const value = valueAt(files.value[loc.file], loc.path) as RawValue | undefined;
    if (value === undefined || isInclude(value)) return undefined;
    const copy = moveIncludes(clone(value), loc.file, file);
    const at = await edit(loc, () => ({ $include: includePath(loc.file, file) }));
    if (!at) return undefined;
    setFile(file, copy);
    selected.value = locKey({ file, path: [] });
    return file;
  }

  /** Add a page after the current one and show it. */
  async function addPage() {
    const root = files.value[dashboardFile.value];
    if (!isMap(root)) return;
    const ids = new Set(dashboard.value?.pages.map((p) => p.id));
    let n = 1;
    while (ids.has(`page-${n}`)) n++;
    const id = `page-${n}`;
    await edit({ file: dashboardFile.value, path: [] }, (target) => {
      if (!isMap(target)) return;
      const pages = (Array.isArray(target.pages) ? target.pages : []) as RawValue[];
      pages.push({ id, title: `Page ${n}`, icon: 'grid', columns: 12, widgets: [] });
      target.pages = pages;
    });
    page.value = id;
    screen.value = 'page';
  }

  return {
    dashboardId,
    workspace,
    entities,
    draft,
    loadError,
    saveState,
    saveError,
    selected,
    selection,
    page,
    currentPage,
    pageLoc,
    screen,
    breakpoint,
    sharedQuestion,
    notice,
    undoCount,
    redoCount,
    dashboardFile,
    files,
    changedFiles,
    staleFiles,
    dashboardFiles,
    dashboard,
    issues,
    load,
    locate,
    locOf,
    usedBy,
    editable,
    edit,
    writeFile,
    undo,
    redo,
    save,
    discard,
    place,
    addWidget,
    remove,
    reorder,
    duplicate,
    setKey,
    replace,
    addPage,
    makeShared,
    titleOf,
  };
}

export type Editor = ReturnType<typeof createEditor>;
