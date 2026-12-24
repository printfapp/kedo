// Domain types shared by the app, CLI and MCP (the workspace schema:
// ./schema), in Date-free primitives: instants are epoch
// minutes (UTC), durations are integer minutes.

export type Id = string;

/** Minutes since 1970-01-01T00:00Z. Minute precision is the product's unit. */
export type EpochMin = number;

export type ScheduleMode = "auto" | "manual";
export type TaskKind = "task" | "milestone";
export type DepType = "FS" | "SS" | "FF" | "SF";
export type Role = "owner" | "editor" | "viewer";

export interface Project {
  id: Id;
  name: string;
  startAt: EpochMin | null;
  timezone: string;
  defaultMode: ScheduleMode;
  archived: boolean;
  /** Secret for the calendar subscription feed; null = off. */
  icsToken: string | null;
  icsCreatedAt: EpochMin | null;
  /** The link stops working at this time; null = never. */
  icsExpiresAt: EpochMin | null;
  /** Last time a calendar app fetched the link (updated at most hourly). */
  icsLastUsedAt: EpochMin | null;
}

export interface Person {
  id: Id;
  name: string;
  color: string;
  userId: Id | null;
  isSelf: boolean;
}

export interface Tag {
  id: Id;
  name: string;
  color: string;
}

export interface Task {
  id: Id;
  projectId: Id;
  parentId: Id | null;
  /** Stable slug for the text format (e.g. "sweep"); null until exported/imported. */
  key: string | null;
  /** Fractional index; siblings are ordered by it. */
  sort: string;
  name: string;
  kind: TaskKind;
  mode: ScheduleMode;
  durationMin: number;
  /** Manual: the fixed start. Auto: "start no earlier than". */
  pinnedStart: EpochMin | null;
  /**
   * Who does it: everyone listed is busy for the whole task (doing it together,
   * decided 2026-12-09). The first is the lead: one colour where only one fits.
   */
  assigneeIds: Id[];
  /** The lead: assigneeIds[0], or null. Kept for places that need one person. */
  assigneeId: Id | null;
  tagIds: Id[];
  notes: string;
  doneAt: EpochMin | null;
  /**
   * Repeat rule ("daily", "every 5d", "mon,wed"…; see core/repeat). A task with
   * a rule is a routine: its children are the generated occurrences.
   */
  repeat: string | null;
  /** Unused since routines v2 (days are computed); kept for old data. */
  repeatThrough: string | null;
  /** Routine: last local date it repeats on ("YYYY-MM-DD"); null = no end. */
  repeatUntil: string | null;
  /** Routine: local dates left out (a day deleted on its own). */
  skipDates: string[];
  /** A stored day of a routine: the routine, and the date it stands for. */
  occurrenceOf: Id | null;
  occursOn: string | null;
  /** Routine as an iCalendar rule, as last written (for the feed); see routineIcs. */
  icsRrule?: string | null;
  icsDtstart?: string | null;
  /** Items to tick off; ticking all of them marks the task done. */
  checklist: ChecklistItem[];
  /** Never planned: it is logged when it happens ("+ Log" on the Calendar). */
  anytime: boolean;
  /**
   * May or may not happen. The plan counts it until
   * it's skipped; links to and from it stay.
   */
  optional: boolean;
  /** An optional task that won't happen: it takes no time, and its successors wait only for what it waited for. */
  skipped: boolean;
  /** A planned amount, e.g. 200 ml of the Feed tracker; its actual is the sum of its entries. */
  planAmount?: number | null;
  planUnit?: string;
  trackerId?: Id | null;
  /** A reminder this many minutes before it starts (0: at the start); null: none. */
  remindMin?: number | null;
  /** Computed cache written by the scheduler. */
  start: EpochMin | null;
  end: EpochMin | null;
}

export interface ChecklistItem {
  text: string;
  done: boolean;
}

export interface Dependency {
  id: Id;
  projectId: Id;
  predId: Id;
  succId: Id;
  type: DepType;
  lagMin: number;
}

export interface TimeLog {
  id: Id;
  taskId: Id;
  personId: Id | null;
  startedAt: EpochMin;
  /** null while a timer is running. */
  endedAt: EpochMin | null;
  note: string;
  /** The tracker it's logged as (a task whose tracker records spans). */
  trackerId?: Id | null;
}

/** What happened: a moment or a span, maybe on a task, maybe of a tracker. */
export interface Entry {
  id: Id;
  taskId: Id | null;
  trackerId: Id | null;
  personId: Id | null;
  at: EpochMin;
  /** Set for a span; null for a moment, or while a timer is running. */
  end: EpochMin | null;
  /** A task's timer that hasn't been stopped (no end yet). */
  running: boolean;
  amount: number | null;
  unit: string;
  /** The tracker's other fields, by key. */
  values: Record<string, string | number>;
  note: string;
}

export interface TrackerField {
  key: string;
  label: string;
  type: "choice" | "number" | "text";
  options?: string[];
  unit?: string;
}

/** A kind of entry (Poop, Feed, …). */
export interface Tracker {
  id: Id;
  name: string;
  icon: string;
  kind: "moment" | "span" | "either";
  /** The unit of its amount ("ml"); empty: no amount. */
  unit: string;
  fields: TrackerField[];
  personId: Id | null;
  sort: number;
  /** A reminder this many minutes after the last entry; null: none. */
  remindAfterMin?: number | null;
}

/** Everyone a task is assigned to (older shapes carry only the lead). */
export function assigneesOf(t: { assigneeIds?: readonly Id[]; assigneeId?: Id | null }): Id[] {
  if (t.assigneeIds?.length) return [...t.assigneeIds];
  return t.assigneeId ? [t.assigneeId] : [];
}
