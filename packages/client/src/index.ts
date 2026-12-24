// Typed access to a workspace's data, shared by the app, CLI and MCP: KedoStore
// is what they use; FileStore (./file.ts) keeps it in a .kedo file.
import type {
  Dependency,
  Entry,
  EpochMin,
  Id,
  ImportDiff,
  ImportTask,
  Person,
  Project,
  StoredTask,
  Tag,
  Task,
  TimeLog,
  Tracker,
} from "@kedo/core";
import type { WorkspaceRecords } from "./copy";

export interface User {
  id: string;
  email: string;
  name: string;
}

/** One of an account's workspaces on a server: what a .kedo file is. */
export interface Workspace {
  id: string;
  name: string;
}

/** A stored task with its lead (assigneeId: the first of assigneeIds). */
export const withLead = (t: StoredTask): Task => ({ ...t, assigneeId: t.assigneeIds[0] ?? null });

/** A time log is an entry on a task that is time: no tracker, or a span. */
export const entryToLog = (e: Entry): TimeLog => ({
  id: e.id,
  taskId: e.taskId ?? "",
  personId: e.personId,
  startedAt: e.at,
  endedAt: e.end,
  note: e.note,
  trackerId: e.trackerId,
});

/**
 * The tracker a task's time is logged as: its tracker
 * when that records spans, so the timer's entry is the tracker's entry too;
 * otherwise none (plain time).
 */
export const timeTracker = (task: Pick<Task, "trackerId">, trackers: readonly Tracker[]): Id | null => {
  const t = task.trackerId ? trackers.find((x) => x.id === task.trackerId) : undefined;
  return t && t.kind !== "moment" ? t.id : null;
};

export type EntryPatch = Partial<Omit<Entry, "id">>;
export type TrackerPatch = Partial<Omit<Tracker, "id">>;

/** A running timer with the task it belongs to (for the Now banner, across projects). */
export interface RunningLog {
  log: TimeLog;
  taskName: string;
  projectId: string;
}

/** Editable task fields. `assigneeId` (one person) is the older shape of `assigneeIds`. */
export type TaskPatch = Partial<
  Pick<
    Task,
    | "parentId"
    | "key"
    | "sort"
    | "name"
    | "kind"
    | "mode"
    | "durationMin"
    | "pinnedStart"
    | "assigneeId"
    | "assigneeIds"
    | "tagIds"
    | "notes"
    | "doneAt"
    | "repeat"
    | "repeatThrough"
    | "repeatUntil"
    | "skipDates"
    | "occurrenceOf"
    | "occursOn"
    | "checklist"
    | "anytime"
    | "optional"
    | "skipped"
    | "planAmount"
    | "remindMin"
    | "planUnit"
    | "trackerId"
  >
>;

/** A task patch in stored fields (assigneeId becomes assigneeIds). */
export function storedTaskPatch(p: TaskPatch): Partial<StoredTask> {
  const { assigneeId, ...rest } = p;
  if ("assigneeId" in p && !("assigneeIds" in p)) return { ...rest, assigneeIds: assigneeId ? [assigneeId] : [] };
  return rest;
}

export type DepPatch = Partial<Pick<Dependency, "type" | "lagMin">>;

export interface ProjectData {
  project: Project;
  tasks: Task[];
  deps: Dependency[];
  logs: TimeLog[];
  /** Entries on this project's tasks with an amount (a task's actual amount). */
  amounts?: Entry[];
}

export type ChangeEvent = { collection: "tasks" | "dependencies" | "entries"; action: string; id: string };

export type LogPatch = Partial<Pick<TimeLog, "personId" | "startedAt" | "endedAt" | "note">>;

/** A time log's change as an entry's. */
export function logToEntryPatch(p: LogPatch): EntryPatch {
  const e: EntryPatch = {};
  if (p.personId !== undefined) e.personId = p.personId;
  if (p.startedAt !== undefined) e.at = p.startedAt;
  if (p.endedAt !== undefined) {
    e.end = p.endedAt;
    e.running = false;
  }
  if (p.note !== undefined) e.note = p.note;
  return e;
}

/** A record id (15 × [a-z0-9]), made here so a batch can refer to records it creates. */
export function newId(): string {
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 15; i++) s += abc[Math.floor(Math.random() * abc.length)];
  return s;
}

/** An imported task's fields, its parent, people and tags resolved (lower-cased names → ids). */
export function importTaskPatch(
  t: ImportTask,
  ids: Readonly<Record<string, Id>>,
  personId: ReadonlyMap<string, Id>,
  tagId: ReadonlyMap<string, Id>,
): TaskPatch {
  return {
    parentId: t.parentKey ? (ids[t.parentKey] ?? null) : null,
    key: t.key,
    sort: t.sort,
    name: t.name,
    kind: t.kind,
    mode: t.mode,
    durationMin: t.durationMin,
    pinnedStart: t.pinnedStart,
    assigneeIds: t.assignees.flatMap((a) => personId.get(a.trim().toLowerCase()) ?? []),
    tagIds: t.tags.flatMap((n) => tagId.get(n.trim().toLowerCase()) ?? []),
    notes: t.notes,
    doneAt: t.doneAt,
    repeat: t.repeat,
    repeatUntil: t.repeatUntil,
    skipDates: t.skipDates,
    checklist: t.checklist,
    anytime: t.anytime,
    optional: t.optional,
    skipped: t.skipped,
  };
}

/** A stored task's fields as a patch (to create it again with the same id: createRecords). */
export function taskAsPatch(t: Task): TaskPatch {
  return {
    parentId: t.parentId,
    key: t.key,
    sort: t.sort,
    name: t.name,
    kind: t.kind,
    mode: t.mode,
    durationMin: t.durationMin,
    pinnedStart: t.pinnedStart,
    assigneeIds: t.assigneeIds,
    tagIds: t.tagIds,
    notes: t.notes,
    doneAt: t.doneAt,
    repeat: t.repeat,
    repeatUntil: t.repeatUntil,
    skipDates: t.skipDates,
    checklist: t.checklist,
    anytime: t.anytime,
    optional: t.optional,
    skipped: t.skipped,
    occurrenceOf: t.occurrenceOf,
    occursOn: t.occursOn,
    planAmount: t.planAmount ?? null,
    remindMin: t.remindMin ?? null,
    planUnit: t.planUnit ?? "",
    trackerId: t.trackerId ?? null,
  };
}

// ---------- the store: what the app, CLI and MCP use ----------

/** A workspace's data, on a server or in a .kedo file (FileStore). */
export interface KedoStore {
  /** Where it's kept. */
  readonly kind: "cloud" | "file";

  listProjects(): Promise<Project[]>;
  createProject(input: { name: string; startAt?: EpochMin | null; timezone?: string }): Promise<Project>;
  renameProject(id: string, name: string): Promise<Project>;
  updateProject(
    id: string,
    patch: { name?: string; startAt?: EpochMin | null; timezone?: string; icsToken?: string | null },
  ): Promise<Project>;
  deleteProject(id: string): Promise<void>;
  loadProject(projectId: string): Promise<ProjectData>;
  loadAll(): Promise<{ projects: Project[]; tasks: Task[]; deps: Dependency[]; logs: TimeLog[] }>;
  subscribeProject(projectId: string, cb: (e: ChangeEvent) => void): Promise<() => Promise<void>>;
  /** A server only (a file has no address calendars can reach). */
  setCalendarLink(
    projectId: Id,
    change: { token?: string | null; expiresAt?: EpochMin | null },
    now?: EpochMin,
  ): Promise<Project>;
  calendarUrl(token: string): string;

  applyPatches(
    tasks: readonly { id: string; patch: TaskPatch }[],
    logs?: readonly { id: string; patch: LogPatch }[],
  ): Promise<void>;
  createTask(projectId: string, patch: TaskPatch & { name: string; sort: string }): Promise<Task>;
  updateTask(id: string, patch: TaskPatch): Promise<Task>;
  deleteTask(id: string): Promise<void>;
  writeTimes(updates: readonly { id: string; start: EpochMin; end: EpochMin }[]): Promise<void>;
  setTaskKeys(keys: ReadonlyMap<Id, string>): Promise<void>;
  applyImport(
    projectId: Id,
    diff: ImportDiff,
    opts: { deleteMissing: boolean; personColor: (n: number) => string },
  ): Promise<{ created: number; updated: number; deleted: number }>;
  createRecords(projectId: Id, tasks: readonly Task[], deps: readonly Dependency[]): Promise<void>;
  writeRoutineFields(
    updates: readonly { id: Id; icsRrule?: string; icsDtstart?: string; occursOn?: string }[],
  ): Promise<void>;
  deleteTasks(ids: readonly Id[]): Promise<void>;
  updateTasks(updates: readonly { id: Id; patch: TaskPatch }[]): Promise<void>;

  createDep(projectId: string, d: Pick<Dependency, "predId" | "succId" | "type" | "lagMin">): Promise<Dependency>;
  updateDep(id: string, patch: DepPatch): Promise<Dependency>;
  deleteDep(id: string): Promise<void>;

  listPeople(): Promise<Person[]>;
  createPerson(name: string, color: string): Promise<Person>;
  updatePerson(id: string, patch: { name?: string; color?: string }): Promise<Person>;
  listTags(): Promise<Tag[]>;
  createTag(name: string, color?: string): Promise<Tag>;
  updateTag(id: string, patch: { name?: string; color?: string }): Promise<Tag>;
  deleteTag(id: string): Promise<void>;
  mergeTag(from: string, into: string): Promise<void>;

  listRunning(): Promise<RunningLog[]>;
  createLog(input: { taskId: string; personId: string | null; startedAt: EpochMin } & LogPatch): Promise<TimeLog>;
  updateLog(id: string, patch: LogPatch): Promise<TimeLog>;
  deleteLog(id: string): Promise<void>;
  startTimer(taskId: string, personId: string | null, at: EpochMin): Promise<TimeLog>;

  listEntries(range?: { from?: EpochMin; to?: EpochMin; trackerId?: Id }): Promise<Entry[]>;
  createEntry(input: EntryPatch & { at: EpochMin }): Promise<Entry>;
  updateEntry(id: Id, patch: EntryPatch): Promise<Entry>;
  deleteEntry(id: Id): Promise<void>;
  listTrackers(): Promise<Tracker[]>;
  createTracker(t: TrackerPatch & { name: string }): Promise<Tracker>;
  updateTracker(id: Id, patch: TrackerPatch): Promise<Tracker>;
  deleteTracker(id: Id): Promise<void>;

  /** Every record of every collection, archived projects too (copying a workspace: copy.ts). */
  readAll(): Promise<WorkspaceRecords>;
  /** Adds these records with their ids as given, references first (copy.ts planCopy); all or nothing. */
  addAll(records: WorkspaceRecords): Promise<void>;
}

export { type CopyPlan, type CopySummary, copyWorkspace, countRecords, planCopy, type WorkspaceRecords } from "./copy";
export { addTrackerSet, ME, missingFrom, type ReadyTracker, TRACKER_SETS, type TrackerSet } from "./defaults";
export { KedoError } from "./errors";
export { FileStore, newWorkspace, type Persist, parseWorkspace, WorkspaceConflict, type WorkspaceDoc } from "./file";
