// Routines v2: a routine is a rule plus a template (its own fields
// and its subtasks, the "parts" of a day). Days are computed for any range; a
// day is stored only when touched, as a task with `occurrenceOf`/`occursOn` and
// a copy of the parts. Stored days replace the computed one for their date.
import { addLocalDays } from "./calendar";
import { localDate, occurrences, parseRepeat, type RepeatRule } from "./repeat";
import { schedule } from "./schedule";
import { localParts, startOfLocalDay, zonedEpoch } from "./time";
import type { Dependency, EpochMin, Id, Task } from "./types";

/** Ids of computed (not stored) day tasks: "v~<source id>~<YYYY-MM-DD>". */
export const virtualId = (sourceId: Id, date: string) => `v~${sourceId}~${date}`;
export function parseVirtualId(id: Id): { sourceId: Id; date: string } | null {
  const m = /^v~(.+)~(\d{4}-\d{2}-\d{2})$/.exec(id);
  return m ? { sourceId: m[1] as Id, date: m[2] as string } : null;
}
export const isVirtual = (id: Id) => id.startsWith("v~");

/** A routine: a valid rule and a fixed first start. */
export const isRoutineTask = (t: Pick<Task, "repeat" | "pinnedStart">) =>
  !!t.repeat && t.pinnedStart != null && parseRepeat(t.repeat) != null;

export interface Partition {
  /** The plan proper: no routines, no routine parts, no stored days. */
  plan: Task[];
  routines: Task[];
  /** Routine id → its parts (all descendants), in tree order. */
  parts: Map<Id, Task[]>;
  /** Routine id → date → the stored day's tasks (root first). */
  stored: Map<Id, Map<string, Task[]>>;
  /** Every task that belongs to a routine (template parts and stored days). */
  inRoutine: Set<Id>;
}

export function partition(tasks: readonly Task[]): Partition {
  const kids = new Map<Id | null, Task[]>();
  for (const t of tasks) kids.set(t.parentId ?? null, [...(kids.get(t.parentId ?? null) ?? []), t]);
  for (const list of kids.values()) list.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
  const subtree = (id: Id): Task[] => (kids.get(id) ?? []).flatMap((k) => [k, ...subtree(k.id)]);
  // A routine's parts stop at a routine nested inside it: that one keeps its own rule and days.
  const partsOf = (id: Id): Task[] =>
    (kids.get(id) ?? []).filter((k) => !(k.repeat && !k.occurrenceOf)).flatMap((k) => [k, ...partsOf(k.id)]);

  const routines = tasks.filter((t) => !!t.repeat && !t.occurrenceOf);
  const parts = new Map<Id, Task[]>();
  const inRoutine = new Set<Id>();
  for (const r of routines) {
    const p = partsOf(r.id);
    parts.set(r.id, p);
    for (const t of p) inRoutine.add(t.id);
  }
  const stored = new Map<Id, Map<string, Task[]>>();
  for (const t of tasks) {
    if (!t.occurrenceOf || !t.occursOn) continue;
    const all = [t, ...subtree(t.id)];
    for (const x of all) inRoutine.add(x.id);
    const byDate = stored.get(t.occurrenceOf) ?? new Map<string, Task[]>();
    byDate.set(t.occursOn, all);
    stored.set(t.occurrenceOf, byDate);
  }
  const routineIds = new Set(routines.map((r) => r.id));
  const plan = tasks.filter((t) => !routineIds.has(t.id) && !inRoutine.has(t.id));
  return { plan, routines, parts, stored, inRoutine };
}

export interface Day {
  routine: Task;
  date: string;
  /** Saved as tasks (touched), or computed from the template. */
  stored: boolean;
  root: Task;
  /** Root first, then its parts in tree order. */
  tasks: Task[];
  deps: Dependency[];
  /** Start/end of every task of the day. */
  times: Map<Id, { start: EpochMin; end: EpochMin }>;
}

const dateStart = (date: string, tz: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return zonedEpoch(y ?? 1970, m ?? 1, d ?? 1, 0, 0, tz);
};

/** The day's start on `date` at the routine's time of day. */
function dayStartOn(routine: Task, date: string, tz: string): EpochMin {
  const c = localParts(routine.pinnedStart ?? 0, tz);
  const [y, m, d] = date.split("-").map(Number);
  return zonedEpoch(y ?? 1970, m ?? 1, d ?? 1, c.hour, c.minute, tz);
}

/** A computed day: the template copied to `date`, with virtual ids. */
export function templateDay(
  routine: Task,
  parts: readonly Task[],
  deps: readonly Dependency[],
  date: string,
  tz: string,
) {
  const start = dayStartOn(routine, date, tz);
  const vid = (id: Id) => virtualId(id, date);
  const fresh = (t: Task): Task => ({
    ...t,
    key: null,
    repeat: null,
    repeatThrough: null,
    repeatUntil: null,
    skipDates: [],
    occurrenceOf: null,
    occursOn: null,
    doneAt: null,
    checklist: t.checklist.map((c) => ({ text: c.text, done: false })),
    start: null,
    end: null,
  });
  const root: Task = {
    ...fresh(routine),
    id: vid(routine.id),
    parentId: null,
    occurrenceOf: routine.id,
    occursOn: date,
    mode: "manual",
    pinnedStart: start,
  };
  const ids = new Set(parts.map((p) => p.id));
  const copies = parts.map((p) => ({
    ...fresh(p),
    id: vid(p.id),
    parentId: p.parentId === routine.id ? root.id : vid(p.parentId as Id),
    pinnedStart:
      p.pinnedStart != null && routine.pinnedStart != null ? start + (p.pinnedStart - routine.pinnedStart) : null,
  }));
  const dayDeps = deps
    .filter((d) => ids.has(d.predId) && ids.has(d.succId))
    .map((d) => ({ ...d, id: vid(d.id), predId: vid(d.predId), succId: vid(d.succId) }));
  return { root, tasks: [root, ...copies], deps: dayDeps };
}

function timesOf(tasks: readonly Task[], deps: readonly Dependency[], start: EpochMin) {
  const out = new Map<Id, { start: EpochMin; end: EpochMin }>();
  try {
    const r = schedule({ projectStart: start, tasks, deps });
    for (const [id, t] of r.times) out.set(id, { start: t.start, end: t.end });
    // The day lasts the routine's own duration; its parts fit inside it (a part
    // that runs past the end is shown as such), like a time box.
    const root = tasks[0];
    const rt = root ? out.get(root.id) : undefined;
    if (root && rt) out.set(root.id, { start: rt.start, end: rt.start + root.durationMin });
  } catch {
    // A loop among parts: fall back to the root's own time.
    const root = tasks[0];
    if (root) out.set(root.id, { start, end: start + root.durationMin });
  }
  return out;
}

/**
 * A routine's days on local dates [from, to): computed from the rule (skipping
 * `skipDates`, ending at `repeatUntil`), or the stored day where there is one.
 */
export function routineDays(
  routine: Task,
  p: Pick<Partition, "parts" | "stored">,
  deps: readonly Dependency[],
  from: EpochMin,
  to: EpochMin,
  tz: string,
): Day[] {
  const rule: RepeatRule | null = routine.repeat ? parseRepeat(routine.repeat) : null;
  const stored = p.stored.get(routine.id) ?? new Map<string, Task[]>();
  const fromDate = localDate(startOfLocalDay(from, tz), tz);
  const toDate = localDate(startOfLocalDay(to - 1, tz), tz);
  const dates = new Set<string>();
  if (rule && routine.pinnedStart != null)
    for (const s of occurrences(routine.pinnedStart, rule, from, to, tz)) {
      const d = localDate(s, tz);
      if (routine.repeatUntil && d > routine.repeatUntil) continue;
      if (routine.skipDates.includes(d)) continue;
      dates.add(d);
    }
  for (const d of stored.keys()) if (d >= fromDate && d <= toDate) dates.add(d);
  const parts = p.parts.get(routine.id) ?? [];
  const days: Day[] = [];
  for (const date of [...dates].sort()) {
    const saved = stored.get(date);
    if (saved) {
      const ids = new Set(saved.map((t) => t.id));
      const dayDeps = deps.filter((d) => ids.has(d.predId) && ids.has(d.succId));
      const root = saved[0] as Task;
      const start = root.pinnedStart ?? dayStartOn(routine, date, tz);
      days.push({
        routine,
        date,
        stored: true,
        root,
        tasks: saved,
        deps: dayDeps,
        times: timesOf(saved, dayDeps, start),
      });
    } else {
      const t = templateDay(routine, parts, deps, date, tz);
      days.push({
        routine,
        date,
        stored: false,
        root: t.root,
        tasks: t.tasks,
        deps: t.deps,
        times: timesOf(t.tasks, t.deps, t.root.pinnedStart ?? 0),
      });
    }
  }
  return days;
}

/** Every routine's days in [from, to). */
export function allDays(tasks: readonly Task[], deps: readonly Dependency[], from: EpochMin, to: EpochMin, tz: string) {
  const p = partition(tasks);
  return p.routines.flatMap((r) => routineDays(r, p, deps, from, to, tz));
}

/**
 * The routines' days whose times overlap [from, to): also a day that starts
 * before `from` and runs into it (a night routine 20:30–07:00 is in the next
 * morning's day and reports). allDays() picks days by their date only.
 */
export function daysOverlapping(
  tasks: readonly Task[],
  deps: readonly Dependency[],
  from: EpochMin,
  to: EpochMin,
  tz: string,
) {
  return allDays(tasks, deps, addLocalDays(from, -2, tz), to, tz).filter((d) =>
    [...d.times.values()].some((t) => t.start < to && Math.max(t.end, t.start + 1) > from),
  );
}

/** The day of `routine` on `date` (computed or stored), or null when it doesn't fall on that date. */
export function dayOn(tasks: readonly Task[], deps: readonly Dependency[], routineId: Id, date: string, tz: string) {
  const p = partition(tasks);
  const r = p.routines.find((x) => x.id === routineId);
  if (!r) return null;
  const from = dateStart(date, tz);
  return routineDays(r, p, deps, from, addLocalDays(from, 1, tz), tz)[0] ?? null;
}

/**
 * Records to save a computed day: new ids for the day and its parts, the root
 * marked `occurrenceOf`/`occursOn`, links copied. `makeId` gives record ids.
 */
export function storeDay(day: Day, makeId: () => Id): { tasks: Task[]; deps: Dependency[]; idMap: Map<Id, Id> } {
  const idMap = new Map<Id, Id>(day.tasks.map((t) => [t.id, makeId()]));
  const tasks = day.tasks.map((t) => {
    const tt = day.times.get(t.id);
    return {
      ...t,
      id: idMap.get(t.id) as Id,
      parentId: t.parentId ? (idMap.get(t.parentId) ?? null) : null,
      start: tt?.start ?? null,
      end: tt?.end ?? null,
    };
  });
  const deps = day.deps.map((d) => ({
    ...d,
    id: makeId(),
    predId: idMap.get(d.predId) as Id,
    succId: idMap.get(d.succId) as Id,
  }));
  return { tasks, deps, idMap };
}

// ---------- calendar feed ----------

const BYDAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/**
 * The routine as an iCalendar rule: RRULE and DTSTART (local wall time, for
 * DTSTART;TZID=…). Written by clients so the feed hook needs no time zones.
 */
export function routineIcs(routine: Task, tz: string): { rrule: string; dtstart: string } | null {
  const rule = routine.repeat ? parseRepeat(routine.repeat) : null;
  if (!rule || routine.pinnedStart == null) return null;
  const p = localParts(routine.pinnedStart, tz);
  const pad = (n: number) => String(n).padStart(2, "0");
  const dtstart = `${p.year}${pad(p.month)}${pad(p.day)}T${pad(p.hour)}${pad(p.minute)}00`;
  const parts: string[] = [];
  if (rule.unit === "day") parts.push("FREQ=DAILY");
  else if (rule.unit === "week") {
    parts.push("FREQ=WEEKLY");
    parts.push(`BYDAY=${(rule.weekdays ?? [p.weekday]).map((d) => BYDAY[d]).join(",")}`);
  } else {
    parts.push("FREQ=MONTHLY");
    // kedo moves the 29th–31st to a short month's last day.
    if (p.day > 28)
      parts.push(`BYMONTHDAY=${Array.from({ length: p.day - 27 }, (_, i) => 28 + i).join(",")}`, "BYSETPOS=-1");
  }
  if (rule.every > 1) parts.push(`INTERVAL=${rule.every}`);
  if (routine.repeatUntil) parts.push(`UNTIL=${routine.repeatUntil.replace(/-/g, "")}T235959`);
  return { rrule: parts.join(";"), dtstart };
}

/**
 * Routine fields the clients keep current when they save times: each routine's
 * feed rule, and the date of stored days that lack one (old data).
 */
export function routineUpkeep(
  tasks: readonly Task[],
  tz: string,
): { id: Id; icsRrule?: string; icsDtstart?: string; occursOn?: string }[] {
  const out: { id: Id; icsRrule?: string; icsDtstart?: string; occursOn?: string }[] = [];
  for (const t of tasks) {
    if (t.repeat && !t.occurrenceOf) {
      const ics = routineIcs(t, tz) ?? { rrule: "", dtstart: "" };
      if ((t.icsRrule ?? "") !== ics.rrule || (t.icsDtstart ?? "") !== ics.dtstart)
        out.push({ id: t.id, icsRrule: ics.rrule, icsDtstart: ics.dtstart });
    }
    if (t.occurrenceOf && !t.occursOn) {
      const at = t.pinnedStart ?? t.start;
      if (at != null) out.push({ id: t.id, occursOn: localDate(at, tz) });
    }
  }
  return out;
}

/** Template ids in day order: the routine, then its parts (as in `partition`). */
const templateOrder = (day: Day, parts: readonly Task[]) => [day.routine.id, ...parts.map((p) => p.id)];

/**
 * The day's task standing for a template task (the routine or one of its parts).
 * Stored days keep the template's order, so their tasks are matched by position.
 */
export function dayTaskFor(day: Day, templateId: Id, parts: readonly Task[]): Task | null {
  if (!day.stored) return day.tasks.find((t) => t.id === virtualId(templateId, day.date)) ?? null;
  const i = templateOrder(day, parts).indexOf(templateId);
  return i >= 0 ? (day.tasks[i] ?? null) : null;
}

/** The template task a day's task stands for. */
export function templateFor(day: Day, dayTaskId: Id, parts: readonly Task[]): Id | null {
  if (!day.stored) return parseVirtualId(dayTaskId)?.sourceId ?? null;
  const i = day.tasks.findIndex((t) => t.id === dayTaskId);
  return i >= 0 ? (templateOrder(day, parts)[i] ?? null) : null;
}

/**
 * The day an id belongs to, for a computed id ("v~…") or a stored day's task,
 * with that task. Null for anything else.
 */
export function findDay(
  tasks: readonly Task[],
  deps: readonly Dependency[],
  id: Id,
  tz: string,
): { day: Day; task: Task } | null {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  let routineId: Id | null = null;
  let date: string | null = null;
  const v = parseVirtualId(id);
  if (v) {
    date = v.date;
    // The source is the routine or one of its parts: walk up to the routine.
    for (let t = byId.get(v.sourceId); t; t = t.parentId ? byId.get(t.parentId) : undefined)
      if (t.repeat && !t.occurrenceOf) {
        routineId = t.id;
        break;
      }
  } else {
    for (let t = byId.get(id); t; t = t.parentId ? byId.get(t.parentId) : undefined)
      if (t.occurrenceOf) {
        routineId = t.occurrenceOf;
        date = t.occursOn;
        break;
      }
  }
  if (!routineId || !date) return null;
  const day = dayOn(tasks, deps, routineId, date, tz);
  const task = day?.tasks.find((t) => t.id === id);
  return day && task ? { day, task } : null;
}

/**
 * "This and following" from `date`: the routine ends the day before, and a copy
 * (template and parts, with their links) starts on `date`, placed right after
 * it. Stored days from `date` on move to the copy. `sort` is the copy's sort key.
 */
export function splitRoutine(
  tasks: readonly Task[],
  deps: readonly Dependency[],
  routineId: Id,
  date: string,
  tz: string,
  makeId: () => Id,
  sort: string,
): {
  create: Task[];
  createDeps: Dependency[];
  updates: { id: Id; patch: Partial<Task> }[];
  idMap: Map<Id, Id>;
} {
  const p = partition(tasks);
  const routine = p.routines.find((r) => r.id === routineId);
  if (!routine) return { create: [], createDeps: [], updates: [], idMap: new Map() };
  const parts = p.parts.get(routineId) ?? [];
  const idMap = new Map<Id, Id>([[routine.id, makeId()], ...parts.map((t) => [t.id, makeId()] as [Id, Id])]);
  const start = dayStartOn(routine, date, tz);
  const shift = routine.pinnedStart != null ? start - routine.pinnedStart : 0;
  const create = [routine, ...parts].map(
    (t): Task => ({
      ...t,
      id: idMap.get(t.id) as Id,
      parentId: t.id === routine.id ? t.parentId : (idMap.get(t.parentId ?? "") ?? t.parentId),
      key: null,
      sort: t.id === routine.id ? sort : t.sort,
      pinnedStart: t.pinnedStart != null ? t.pinnedStart + shift : null,
      skipDates: t.id === routine.id ? routine.skipDates.filter((d) => d >= date) : t.skipDates,
      start: null,
      end: null,
    }),
  );
  const ids = new Set(parts.map((t) => t.id));
  const createDeps = deps
    .filter((d) => ids.has(d.predId) && ids.has(d.succId))
    .map((d) => ({ ...d, id: makeId(), predId: idMap.get(d.predId) as Id, succId: idMap.get(d.succId) as Id }));
  const before = localDate(addLocalDays(dateStart(date, tz), -1, tz), tz);
  const moved = [...(p.stored.get(routineId)?.entries() ?? [])].filter(([d]) => d >= date);
  const updates = [
    { id: routine.id, patch: { repeatUntil: before } as Partial<Task> },
    ...moved.map(([, list]) => ({ id: (list[0] as Task).id, patch: { occurrenceOf: idMap.get(routine.id) as Id } })),
  ];
  return { create, createDeps, updates, idMap };
}

/** A patch for a template task: a moved start keeps the template's own first date. */
export function templatePatch<P extends { pinnedStart?: EpochMin | null; mode?: Task["mode"] }>(
  template: Pick<Task, "pinnedStart">,
  patch: P,
  tz: string,
): P {
  if (patch.pinnedStart == null || template.pinnedStart == null) return patch;
  const d = localParts(template.pinnedStart, tz);
  const c = localParts(patch.pinnedStart, tz);
  return { ...patch, pinnedStart: zonedEpoch(d.year, d.month, d.day, c.hour, c.minute, tz), mode: "manual" };
}
