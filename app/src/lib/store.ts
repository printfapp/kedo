// UI state (not server data): selection, zoom, toggles, dialog state.
import type { GroupBy, Measure } from "@kedo/core";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { currentConnectionId, uiKey } from "./connections";
import type { Fit } from "./timescale";

export type CalMode = "day" | "week" | "month";
export type ReportRange = "today" | "week" | "month" | "custom";

/** Task grid columns: label, default width and the narrowest it may get. */
export const GRID_COLS = [
  { label: "#", width: 48, min: 36 },
  { label: "Name", width: 200, min: 100 },
  { label: "Dur", width: 64, min: 44 },
  { label: "Start", width: 92, min: 56 },
  { label: "End", width: 92, min: 56 },
  // Off by default (like MS Project's Predecessors); typed like quick-add: 1.1, ss:1.2+10m.
  { label: "Depends on", width: 96, min: 56 },
  { label: "Who", width: 72, min: 44 },
  { label: "Tags", width: 88, min: 44 },
] as const;

export interface TaskMenuAt {
  x: number;
  y: number;
  id: string;
  name: string;
  start: number | null;
  end: number | null;
  tz: string;
  /** Which view opened it: the Gantt list can also rename and indent. */
  where: "gantt" | "calendar";
  /** Other tasks wait for it: the menu offers the three ways to delete. */
  linked?: boolean;
}

export type TaskAction =
  | "rename"
  | "duplicate"
  | "indent"
  | "outdent"
  | "delete"
  | "deleteReconnect"
  | "deleteKeep"
  | "deletePlain"
  | "chain"
  | "unchain"
  | "show";
/** The task menu asks the open view to act (the view owns indent / delete logic). */
export function taskAction(action: TaskAction, id: string) {
  window.dispatchEvent(new CustomEvent("kedo:task-action", { detail: { action, id } }));
}
export function onTaskAction(f: (action: TaskAction, id: string) => void): () => void {
  const h = (e: Event) => {
    const d = (e as CustomEvent<{ action: TaskAction; id: string }>).detail;
    f(d.action, d.id);
  };
  window.addEventListener("kedo:task-action", h);
  return () => window.removeEventListener("kedo:task-action", h);
}

/** The sidebar's people filter as a test: does this task show? ("" in `hidden` = Nobody). */
export function shownBy(hidden: readonly string[], hiddenTags: readonly string[] = []) {
  const off = new Set(hidden);
  const offTags = new Set(hiddenTags);
  return (t: { assigneeIds?: readonly string[]; assigneeId?: string | null; tagIds?: readonly string[] }) => {
    // The sidebar's filters: a task shows when someone on it is shown (or nobody is on
    // it and "Nobody" is shown) and, likewise, one of its tags (or "No tag").
    if (off.size) {
      const who = t.assigneeIds?.length ? t.assigneeIds : t.assigneeId ? [t.assigneeId] : [];
      if (!(who.length ? who.some((id) => !off.has(id)) : !off.has(""))) return false;
    }
    if (offTags.size) {
      const tags = t.tagIds ?? [];
      if (!(tags.length ? tags.some((id) => !offTags.has(id)) : !offTags.has(""))) return false;
    }
    return true;
  };
}

/** The selected tasks: several after Ctrl/⌘- or Shift-click, else the one selected. */
export function selection(u: Pick<UiState, "selectedId" | "selectedIds">): string[] {
  if (!u.selectedId) return [];
  return u.selectedIds.includes(u.selectedId) ? u.selectedIds : [u.selectedId];
}

/** Opens the task menu at the pointer (a right-click). */
export function openTaskMenu(
  e: { clientX: number; clientY: number; preventDefault: () => void },
  at: Omit<TaskMenuAt, "x" | "y">,
) {
  e.preventDefault();
  useUi.getState().set({ taskMenu: { x: e.clientX, y: e.clientY, ...at } });
}

interface UiState {
  /** The selected task (the one the details panel shows). */
  selectedId: string | null;
  /** More rows picked with Ctrl/⌘- or Shift-click; counts only while it includes selectedId. */
  selectedIds: string[];
  editingId: string | null;
  collapsed: Record<string, boolean>;
  /** Gantt timeline zoom, in pixels per minute. */
  ganttPx: number;
  /** What the timeline is fitted to; null after zooming by hand. */
  ganttFit: Fit | null;
  /** Task grid column widths in px (#, Name, Dur, Start, End, Depends on, Who, Tags). */
  gridCols: number[];
  /** Task grid columns switched off (labels; # and Name always show). */
  gridHidden: string[];
  /** Task list pane width in px; null = as wide as its columns, 0 = hidden. */
  gridPane: number | null;
  showCritical: boolean;
  showActuals: boolean;
  /** The timeline's overview (minimap): open, or collapsed to a button in its top-right corner. */
  showOverview: boolean;
  inspectorOpen: boolean;
  /** People switched off in the sidebar ("" = Nobody): their tasks are hidden in every view. */
  hiddenPeople: string[];
  /** Tags switched off in the sidebar ("" = No tag), the same way. */
  hiddenTags: string[];
  /** The left pane (projects, people, tags). */
  sidebarOpen: boolean;
  /** Details panel width in px. */
  inspectorWidth: number;
  newTaskOpen: boolean;
  newTaskMode: "form" | "text";
  /** Who the last new task got (person ids joined by ",", "" = nobody); null = never chosen, so Me. */
  newTaskWho: string | null;
  /** New task: "Create more" (Enter keeps the dialog open for the next task). */
  newTaskMore: boolean;
  /** Duration of the last task added or changed, in minutes: new tasks start with it. */
  newTaskDur: number;
  /** Deleting a task others wait for: ask, or the remembered answer (Settings › Editing). */
  deleteLinked: "ask" | "reconnect" | "keep" | "plain";
  /** Dropping a task between two linked tasks: ask, or the remembered answer. */
  chainOnDrop: "ask" | "insert" | "move";
  /** The Settings dialog (account menu). */
  settingsOpen: boolean;
  /** A task to bring into view when the Gantt opens (Calendar › Show in Gantt). */
  revealId: string | null;
  /** The row Enter just added: Esc on its untouched name removes it again. */
  newRowId: string | null;
  /** A row whose Duration cell opens for editing (Tab from its name). */
  editingDur: string | null;
  /** Start (and person) picked on the Calendar for the New task dialog. */
  newTaskPreset: { at?: number; assigneeId?: string | null } | null;
  calMode: CalMode;
  /** Any instant inside the day/week/month shown; null = today. */
  calDate: number | null;
  splitByPerson: boolean;
  reportRange: ReportRange;
  /** Any instant inside the day/week/month reported; null = today. Custom: the first day. */
  reportDate: number | null;
  /** Custom range: last day (inclusive). */
  reportUntil: number | null;
  reportGroup: GroupBy;
  reportMeasure: Measure;
  reportAll: boolean;
  netCritical: boolean;
  /** Network: parent tasks as frames around their children. */
  netGroup: boolean;
  /** Pending link drag on the Gantt: from this task's end. */
  linkFrom: string | null;
  /** Right-click menu on a task (rows, bars, Calendar events). */
  taskMenu: TaskMenuAt | null;
  /** Short message at the bottom of the screen. */
  toast: string | null;
  /** A button on that message (Undo). */
  toastAction: { label: string; run: () => void } | null;
  /** Per tracker: the values last logged, used by a one-tap Track. */
  lastTrack: Record<string, { values: Record<string, string>; amount: number | null }>;
  /**
   * The entry being edited (Calendar's tracker lane, a tracker's page), or a new
   * one for a tracker (Track ▾, the Track box's Details…). `tz`: shown in that
   * time zone (the project's in the Calendar), else this computer's.
   */
  entryEdit:
    | ((
        | { id: string }
        | {
            trackerId: string;
            at?: number;
            end?: number;
            amount?: number | null;
            values?: Record<string, string>;
          }
      ) & { tz?: string })
    | null;
  /** The trackers in the top bar, in order (at most 6); null: the first three. */
  pinnedTrackers: string[] | null;
  /** Running timers of span trackers: tracker id → start (EpochMin). */
  timers: Record<string, number>;
  /** The Track box (L): open, with this text to start. */
  trackBox: string | null;
  /** A name for the next New tracker (from the Track box). */
  newTrackerName: string;
  select: (id: string | null) => void;
  /** Select a task and show its details (a double-click on it, anywhere). */
  open: (id: string) => void;
  edit: (id: string | null) => void;
  /** `def`: whether the row starts collapsed (routines do). */
  toggleCollapsed: (id: string, def?: boolean) => void;
  set: (patch: Partial<Omit<UiState, "select" | "open" | "edit" | "toggleCollapsed" | "set">>) => void;
}

/** True on the second click on `id` within 400ms (bars and events take the pointer, so no dblclick). */
let lastClick = { id: "", at: 0 };
export function isDoubleClick(id: string): boolean {
  const now = Date.now();
  const yes = lastClick.id === id && now - lastClick.at < 400;
  lastClick = yes ? { id: "", at: 0 } : { id, at: now };
  return yes;
}

export const useUi = create<UiState>()(
  persist(
    (set) => ({
      selectedId: null,
      selectedIds: [],
      editingId: null,
      collapsed: {},
      ganttPx: 0.6,
      ganttFit: "day",
      gridCols: GRID_COLS.map((c) => c.width),
      gridHidden: ["Depends on"],
      gridPane: null,
      showCritical: false,
      showActuals: true,
      showOverview: false,
      inspectorOpen: true,
      sidebarOpen: true,
      hiddenPeople: [],
      hiddenTags: [],
      inspectorWidth: 300,
      newTaskOpen: false,
      newTaskMode: "form",
      newTaskWho: null,
      newTaskMore: false,
      newTaskDur: 30,
      editingDur: null,
      newRowId: null,
      revealId: null,
      settingsOpen: false,
      deleteLinked: "ask",
      chainOnDrop: "ask",
      newTaskPreset: null,
      calMode: "week",
      calDate: null,
      splitByPerson: true,
      reportRange: "week",
      reportDate: null,
      reportUntil: null,
      reportGroup: "tagPerson",
      reportMeasure: "both",
      reportAll: false,
      netCritical: true,
      netGroup: true,
      linkFrom: null,
      toast: null,
      toastAction: null,
      lastTrack: {},
      entryEdit: null,
      pinnedTrackers: null,
      timers: {},
      trackBox: null,
      newTrackerName: "",
      taskMenu: null,
      select: (id) => set({ selectedId: id, selectedIds: id ? [id] : [] }),
      open: (id) => set({ selectedId: id, inspectorOpen: true }),
      edit: (id) => set({ editingId: id }),
      toggleCollapsed: (id, def = false) =>
        set((s) => ({ collapsed: { ...s.collapsed, [id]: !(s.collapsed[id] ?? def) } })),
      set: (patch) => set(patch),
    }),
    {
      // Per saved connection; the first keeps "kedo.ui".
      name: uiKey(currentConnectionId()),
      // 1: "Depends on" column added before Who, off by default.
      version: 1,
      migrate: (saved, from) => {
        const s = (saved ?? {}) as Partial<UiState>;
        if (from < 1) {
          if (Array.isArray(s.gridCols) && s.gridCols.length === 7) s.gridCols.splice(5, 0, 96);
          s.gridHidden = [...(s.gridHidden ?? []), "Depends on"];
        }
        return s as UiState;
      },
      // Only preferences survive a reload; selection and dialogs don't.
      partialize: (s) => ({
        collapsed: s.collapsed,
        ganttPx: s.ganttPx,
        ganttFit: s.ganttFit,
        gridCols: s.gridCols,
        gridHidden: s.gridHidden,
        gridPane: s.gridPane,
        showCritical: s.showCritical,
        showActuals: s.showActuals,
        showOverview: s.showOverview,
        inspectorOpen: s.inspectorOpen,
        sidebarOpen: s.sidebarOpen,
        hiddenPeople: s.hiddenPeople,
        hiddenTags: s.hiddenTags,
        deleteLinked: s.deleteLinked,
        chainOnDrop: s.chainOnDrop,
        inspectorWidth: s.inspectorWidth,
        newTaskMode: s.newTaskMode,
        newTaskWho: s.newTaskWho,
        newTaskMore: s.newTaskMore,
        newTaskDur: s.newTaskDur,
        calMode: s.calMode,
        lastTrack: s.lastTrack,
        pinnedTrackers: s.pinnedTrackers,
        timers: s.timers,
        splitByPerson: s.splitByPerson,
        reportRange: s.reportRange,
        reportGroup: s.reportGroup,
        reportMeasure: s.reportMeasure,
        reportAll: s.reportAll,
        netCritical: s.netCritical,
        netGroup: s.netGroup,
      }),
    },
  ),
);

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(message: string, action?: { label: string; run: () => void }) {
  useUi.getState().set({ toast: message, toastAction: action ?? null });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => useUi.getState().set({ toast: null, toastAction: null }), action ? 7000 : 4000);
}

/**
 * A row's collapsed state. (Routines fold like groups: their rows are their parts;
 * their days show as small bars on the routine's row and in the Calendar.)
 */
export const isCollapsed = (collapsed: Record<string, boolean>, t: { id: string; repeat: string | null }) =>
  !!collapsed[t.id];
