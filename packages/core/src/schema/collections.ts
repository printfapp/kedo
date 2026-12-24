// THE workspace schema: every collection and field a
// workspace has, on a server and in a .kedo file alike.
//
// Changing it: change the type in ../types.ts and the field here (TypeScript
// insists they match), change the server's collections the same way, and
// give .kedo files a new version with an upgrade step in ./upgrades.ts (schema.test.ts
// insists on that).
import type { Dependency, Entry, Person, Project, Tag, Task, Tracker } from "../types";
import { type CollectionDef, collection } from "./define";

/** A task as it's stored (assigneeId isn't: it's the first of assigneeIds). */
export type StoredTask = Omit<Task, "assigneeId">;

const date = { kind: "date" } as const;
const bool = { kind: "bool" } as const;
const optionalText = { kind: "text", nullable: true } as const;

export const projects = collection<Project>({
  name: "projects",
  owned: true,
  fields: {
    name: { kind: "text", required: true },
    startAt: { ...date, cloud: "start_at" },
    timezone: { kind: "text", default: "UTC" },
    defaultMode: { kind: "select", values: ["auto", "manual"], default: "auto", cloud: "default_mode" },
    archived: bool,
    icsToken: { ...optionalText, cloud: "ics_token" },
    icsCreatedAt: { ...date, cloud: "ics_created_at" },
    icsExpiresAt: { ...date, cloud: "ics_expires_at" },
    icsLastUsedAt: { ...date, cloud: "ics_last_used_at" },
  },
  unique: [{ fields: ["icsToken"], unlessEmpty: "icsToken" }],
});

export const people = collection<Person>({
  name: "people",
  owned: true,
  fields: {
    name: { kind: "text", required: true },
    color: { kind: "text", default: "#888888" },
    userId: { kind: "relation", to: "users", cloud: "user" },
    isSelf: { ...bool, cloud: "is_self" },
  },
  unique: [],
});

export const tags = collection<Tag>({
  name: "tags",
  owned: true,
  fields: {
    name: { kind: "text", required: true },
    color: { kind: "text" },
  },
  unique: [{ fields: ["name"], perWorkspace: true }],
});

export const trackers = collection<Tracker>({
  name: "trackers",
  owned: true,
  fields: {
    name: { kind: "text", required: true },
    icon: { kind: "text" },
    kind: { kind: "select", values: ["moment", "span", "either"], default: "moment", required: true },
    unit: { kind: "text" },
    fields: { kind: "json", default: [] },
    personId: { kind: "relation", to: "people", cloud: "person" },
    sort: { kind: "number" },
    remindAfterMin: { kind: "minutes", cloud: "remind_after_min" },
  },
  unique: [{ fields: ["name"], perWorkspace: true }],
});

export const tasks = collection<StoredTask & { id: string }>({
  name: "tasks",
  owned: false,
  fields: {
    projectId: { kind: "relation", to: "projects", required: true, cascade: true, cloud: "project" },
    parentId: { kind: "relation", to: "tasks", cascade: true, cloud: "parent" },
    key: optionalText,
    sort: { kind: "text", required: true },
    name: { kind: "text", required: true },
    kind: { kind: "select", values: ["task", "milestone"], default: "task" },
    mode: { kind: "select", values: ["auto", "manual"], default: "auto" },
    durationMin: { kind: "number", int: true, cloud: "duration_min" },
    pinnedStart: { ...date, cloud: "pinned_start" },
    assigneeIds: { kind: "relation", to: "people", many: true, cloud: "assignees" },
    tagIds: { kind: "relation", to: "tags", many: true, cloud: "tags" },
    notes: { kind: "text", editor: true },
    doneAt: { ...date, cloud: "done_at" },
    repeat: optionalText,
    repeatThrough: { ...optionalText, cloud: "repeat_through" },
    repeatUntil: { ...optionalText, cloud: "repeat_until" },
    skipDates: { kind: "json", default: [], cloud: "skip_dates" },
    occurrenceOf: { kind: "relation", to: "tasks", cascade: true, cloud: "occurrence_of" },
    occursOn: { ...optionalText, cloud: "occurs_on" },
    icsRrule: { ...optionalText, cloud: "ics_rrule" },
    icsDtstart: { ...optionalText, cloud: "ics_dtstart" },
    checklist: { kind: "json", default: [] },
    anytime: bool,
    optional: bool,
    skipped: bool,
    planAmount: { kind: "amount", unit: "planUnit", cloud: "plan_amount" },
    planUnit: { kind: "text", cloud: "plan_unit" },
    trackerId: { kind: "relation", to: "trackers", cloud: "tracker" },
    remindMin: { kind: "minutes", cloud: "remind_min" },
    start: date,
    end: date,
  },
  unique: [{ fields: ["projectId", "key"], unlessEmpty: "key" }],
});

export const dependencies = collection<Dependency>({
  name: "dependencies",
  owned: false,
  fields: {
    projectId: { kind: "relation", to: "projects", required: true, cascade: true, cloud: "project" },
    predId: { kind: "relation", to: "tasks", required: true, cascade: true, cloud: "pred" },
    succId: { kind: "relation", to: "tasks", required: true, cascade: true, cloud: "succ" },
    type: { kind: "select", values: ["FS", "SS", "FF", "SF"], default: "FS", required: true },
    lagMin: { kind: "number", int: true, cloud: "lag_min" },
  },
  unique: [{ fields: ["predId", "succId"] }],
});

export const entries = collection<Entry>({
  name: "entries",
  owned: true,
  fields: {
    taskId: { kind: "relation", to: "tasks", cascade: true, cloud: "task" },
    trackerId: { kind: "relation", to: "trackers", cloud: "tracker" },
    personId: { kind: "relation", to: "people", cloud: "person" },
    at: { kind: "date", required: true },
    end: date,
    running: bool,
    amount: { kind: "amount", unit: "unit" },
    unit: { kind: "text" },
    values: { kind: "json", default: {} },
    note: { kind: "text" },
  },
  unique: [],
});

/** Every collection, in the order a workspace is written (what others point at first). */
export const COLLECTIONS = [projects, people, tags, trackers, tasks, dependencies, entries] as const;
export const ALL = COLLECTIONS as unknown as readonly CollectionDef<unknown>[];
