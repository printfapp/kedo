// Loading a project with its schedule, and keeping the server copy in sync the
// way the app does: routine occurrences generated ahead, computed start/end
// written back (so the calendar feed, reports and other clients see them).
import { type KedoStore, newId, type ProjectData, type TaskPatch } from "@kedo/client";
import {
  addLocalDays,
  buildTree,
  CycleError,
  changedTimes,
  dayTaskFor,
  type EpochMin,
  findDay,
  flatten,
  type Id,
  localDate,
  type Partition,
  type Person,
  partition,
  routineUpkeep,
  type ScheduleResult,
  schedule,
  splitRoutine,
  startOfLocalDay,
  storeDay,
  type Tag,
  type Task,
  templateFor,
  templatePatch,
  wbsNumbers,
  zonedEpoch,
} from "@kedo/core";
import { generateKeyBetween } from "fractional-indexing";

export interface Loaded {
  data: ProjectData;
  people: Person[];
  tags: Tag[];
  /** Grid order (depth-first). */
  ordered: Task[];
  byId: Map<Id, Task>;
  wbs: Map<Id, string>;
  children: Map<Id | null, Task[]>;
  /** null when links form a loop. */
  result: ScheduleResult | null;
  cycle: Id[] | null;
  projectStart: EpochMin;
  /** Routines, their parts and stored days (routines v2). */
  parts: Partition;
}

export function analyse(data: ProjectData, people: Person[], tags: Tag[], now: EpochMin): Loaded {
  // Stored routine days aren't listed (they are reached as <routine>@<day>); the
  // schedule covers the plan, not routines or their parts.
  const parts = partition(data.tasks);
  const storedIds = new Set([...parts.stored.values()].flatMap((m) => [...m.values()].flat().map((t) => t.id)));
  const tree = buildTree(data.tasks.filter((t) => !storedIds.has(t.id)));
  const projectStart = data.project.startAt ?? startOfLocalDay(now, data.project.timezone);
  let result: ScheduleResult | null = null;
  let cycle: Id[] | null = null;
  try {
    // Anytime tasks are logged when they happen, never planned.
    const plan = parts.plan.filter((t) => !t.anytime);
    const planIds = new Set(plan.map((t) => t.id));
    result = schedule({
      projectStart,
      tasks: plan,
      deps: data.deps.filter((d) => planIds.has(d.predId) && planIds.has(d.succId)),
    });
  } catch (e) {
    if (e instanceof CycleError) cycle = e.taskIds;
    else throw e;
  }
  const children = new Map<Id | null, Task[]>();
  for (const t of flatten(tree)) {
    const p = t.parentId && tree.byId.has(t.parentId) ? t.parentId : null;
    children.set(p, [...(children.get(p) ?? []), t]);
  }
  return {
    data,
    people,
    tags,
    ordered: flatten(tree),
    byId: new Map(data.tasks.map((t) => [t.id, t])),
    wbs: wbsNumbers(tree),
    children,
    result,
    cycle,
    projectStart,
    parts,
  };
}

/** Start/end of a task: the plan's schedule, or its routine day's. */
export function timesOf(l: Loaded, t: Task): { start: EpochMin; end: EpochMin } | null {
  const tt = l.result?.times.get(t.id);
  if (tt) return { start: tt.start, end: tt.end };
  const f = findDay(l.data.tasks, l.data.deps, t.id, l.data.project.timezone);
  return f?.day.times.get(t.id) ?? null;
}

/** Saves a computed routine day (if it isn't yet) and gives the stored id for `id`. */
export async function storeIfComputed(c: KedoStore, l: Loaded, id: Id): Promise<Id> {
  const f = findDay(l.data.tasks, l.data.deps, id, l.data.project.timezone);
  if (!f || f.day.stored) return id;
  const saved = storeDay(f.day, newId);
  await c.createRecords(l.data.project.id, saved.tasks, saved.deps);
  return saved.idMap.get(id) ?? id;
}

/** Loads a project, keeps routine fields current and writes back changed times. */
export async function sync(c: KedoStore, projectId: Id, now: EpochMin): Promise<Loaded> {
  const [people, tags] = await Promise.all([c.listPeople(), c.listTags()]);
  const data = await c.loadProject(projectId);
  // Routines v2: days are computed; keep the routines' feed rule and stored days' dates current.
  const upkeep = routineUpkeep(data.tasks, data.project.timezone);
  if (upkeep.length) await c.writeRoutineFields(upkeep);
  const l = analyse(data, people, tags, now);
  if (l.result) {
    const updates = changedTimes(data.tasks, l.result);
    if (updates.length) {
      await c.writeTimes(updates);
      const byId = new Map(updates.map((u) => [u.id, u]));
      for (const t of data.tasks) {
        const u = byId.get(t.id);
        if (u) Object.assign(t, { start: u.start, end: u.end });
      }
    }
  }
  return l;
}

/** Sort key for a new last child of `parentId`. */
export function sortAtEnd(l: Loaded, parentId: Id | null): string {
  const last = (l.children.get(parentId) ?? []).at(-1)?.sort ?? null;
  try {
    return generateKeyBetween(last, null);
  } catch {
    return generateKeyBetween(null, null);
  }
}

/** Inside a routine: one of its parts (or a stored day's task). */
export const inRoutine = (l: Loaded, t: Task) => l.parts.inRoutine.has(t.id);
export const hasChildren = (l: Loaded, id: Id) => (l.children.get(id)?.length ?? 0) > 0;

export type DayScope = "day" | "following" | "all";

/** A task by id: a plan / template task, or a routine day's task (computed or stored). */
export function taskById(l: Loaded, id: Id): Task | null {
  return l.byId.get(id) ?? findDay(l.data.tasks, l.data.deps, id, l.data.project.timezone)?.task ?? null;
}

/**
 * Edits `id`: for a routine day's task, the scope says which days;
 * other tasks are simply updated. Returns the id to show afterwards.
 */
export async function applyDayEdit(c: KedoStore, l: Loaded, id: Id, patch: TaskPatch, scope: DayScope, now: EpochMin) {
  const tz = l.data.project.timezone;
  const f = findDay(l.data.tasks, l.data.deps, id, tz);
  if (!f) {
    await c.updateTask(id, patch);
    return id;
  }
  const { day } = f;
  const routine = day.routine;
  const parts = l.parts.parts.get(routine.id) ?? [];
  const templateId = templateFor(day, id, parts);
  const first = routine.pinnedStart != null ? localDate(routine.pinnedStart, tz) : day.date;
  if (scope === "day" || !templateId) {
    const real = await storeIfComputed(c, l, id);
    await c.updateTask(real, patch);
    return real;
  }
  if (scope === "following" && day.date > first) {
    const next = l.data.tasks
      .filter((t) => (t.parentId ?? null) === (routine.parentId ?? null) && t.sort > routine.sort)
      .reduce<string | null>((a, t) => (a == null || t.sort < a ? t.sort : a), null);
    let sort: string;
    try {
      sort = generateKeyBetween(routine.sort, next);
    } catch {
      sort = `${routine.sort}V`;
    }
    const split = splitRoutine(l.data.tasks, l.data.deps, routine.id, day.date, tz, newId, sort);
    const target = split.create.find((t) => t.id === split.idMap.get(templateId));
    if (target) Object.assign(target, templatePatch(target, patch, tz));
    await c.createRecords(l.data.project.id, split.create, split.createDeps);
    await c.updateTasks(split.updates as { id: Id; patch: TaskPatch }[]);
    return split.idMap.get(templateId) ?? templateId;
  }
  // All days: the template, and stored days from today on that aren't done.
  const template = l.byId.get(templateId);
  if (!template) return id;
  const today = localDate(now, tz);
  const updates: { id: Id; patch: TaskPatch }[] = [{ id: templateId, patch: templatePatch(template, patch, tz) }];
  for (const [date, list] of l.parts.stored.get(routine.id) ?? []) {
    if (date < today) continue;
    const t = dayTaskFor({ ...day, date, stored: true, root: list[0] as Task, tasks: list }, templateId, parts);
    if (t && t.doneAt == null)
      updates.push({ id: t.id, patch: templatePatch({ pinnedStart: t.pinnedStart }, patch, tz) });
  }
  await c.updateTasks(updates);
  return templateId;
}

/** Deletes a routine day: skip it, end the routine before it, or delete the routine. */
export async function deleteDay(c: KedoStore, l: Loaded, id: Id, scope: DayScope) {
  const tz = l.data.project.timezone;
  const f = findDay(l.data.tasks, l.data.deps, id, tz);
  if (!f) return;
  const { day } = f;
  const routine = day.routine;
  const stored = [...(l.parts.stored.get(routine.id)?.entries() ?? [])];
  if (scope === "all") return c.deleteTask(routine.id);
  if (scope === "following") {
    const [y, m, d] = day.date.split("-").map(Number);
    const before = localDate(addLocalDays(zonedEpoch(y ?? 1970, m ?? 1, d ?? 1, 12, 0, tz), -1, tz), tz);
    await c.deleteTasks(stored.filter(([dd]) => dd >= day.date).map(([, list]) => (list[0] as Task).id));
    return c.updateTask(routine.id, { repeatUntil: before });
  }
  if (day.stored) await c.deleteTask(day.root.id);
  await c.updateTask(routine.id, { skipDates: [...new Set([...routine.skipDates, day.date])].sort() });
}
