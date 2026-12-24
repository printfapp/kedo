// Routines v2 in the app: computed days, storing a day when it is
// touched, and applying an edit to This day / This and following / All days.
import { newId, type TaskPatch } from "@kedo/client";
import {
  addLocalDays,
  type Day,
  daysOverlapping,
  dayTaskFor,
  findDay,
  type Id,
  localDate,
  localParts,
  partition,
  splitRoutine,
  storeDay,
  type Task,
  templateFor,
  templatePatch,
  zonedEpoch,
} from "@kedo/core";
import type { QueryClient } from "@tanstack/react-query";
import { generateKeyBetween } from "fractional-indexing";
import { create } from "zustand";
import { confirmBox } from "./ask";
import { kedo } from "./kedo";
import { projectKey, type Scheduled } from "./project";
import { useUi } from "./store";

export type Scope = "day" | "following" | "all";

/** Days of every routine in [from, to). */
export const daysIn = (s: Scheduled, from: number, to: number): Day[] =>
  daysOverlapping(s.data.tasks, s.data.deps, from, to, s.data.project.timezone);

/** The routine day an id belongs to (computed "v~…" or stored), with its task. */
export const dayOf = (s: Scheduled, id: Id | null) =>
  id ? findDay(s.data.tasks, s.data.deps, id, s.data.project.timezone) : null;

const refresh = (qc: QueryClient, s: Scheduled) => qc.invalidateQueries({ queryKey: projectKey(s.data.project.id) });

/** Days being stored (or stored this session): computed id → stored id. */
const storing = new Map<string, Promise<Map<Id, Id>>>();

/**
 * Saves a computed day (if it isn't yet) and returns the stored id for `id`.
 * Quick successive edits of one day share a single save.
 */
export async function ensureStored(s: Scheduled, id: Id, qc: QueryClient): Promise<Id> {
  const found = dayOf(s, id);
  if (!found || found.day.stored) return id;
  const key = `${found.day.routine.id}~${found.day.date}`;
  let job = storing.get(key);
  if (!job) {
    const saved = storeDay(found.day, newId);
    job = kedo.createRecords(s.data.project.id, saved.tasks, saved.deps).then(async () => {
      await refresh(qc, s);
      return saved.idMap;
    });
    storing.set(key, job);
    job.catch(() => storing.delete(key));
  }
  const idMap = await job;
  const real = idMap.get(id) ?? id;
  // Keep the details panel on this day: its id changed.
  if (useUi.getState().selectedId === id) useUi.getState().select(real);
  return real;
}

/** Edits that only ever concern one day: ticks, done, time. */
export function isDayOnly(task: Task, patch: TaskPatch): boolean {
  const keys = Object.keys(patch);
  const onlyTicks =
    !!patch.checklist &&
    patch.checklist.length === task.checklist.length &&
    patch.checklist.every((c, i) => c.text === task.checklist[i]?.text);
  return keys.every((k) => k === "doneAt" || (k === "checklist" && onlyTicks));
}

/** `day`'s date at `clock`'s local time of day. */
const onDate = (date: string, clock: number, tz: string) => {
  const [y, m, d] = date.split("-").map(Number);
  const c = localParts(clock, tz);
  return zonedEpoch(y ?? 1970, m ?? 1, d ?? 1, c.hour, c.minute, tz);
};

/**
 * Applies `patch` to the day task `id` for the chosen scope. `mutate` is the
 * app's ordered, optimistic task update, used once the day is stored.
 */
export async function applyScoped(
  s: Scheduled,
  id: Id,
  patch: TaskPatch,
  scope: Scope,
  qc: QueryClient,
  mutate: (id: Id, patch: TaskPatch) => void,
) {
  const tz = s.data.project.timezone;
  const found = dayOf(s, id);
  if (!found) return;
  const { day } = found;
  const p = partition(s.data.tasks);
  const parts = p.parts.get(day.routine.id) ?? [];
  const templateId = templateFor(day, id, parts);
  const first = day.routine.pinnedStart != null ? localDate(day.routine.pinnedStart, tz) : day.date;

  if (scope === "day" || !templateId) {
    const real = await ensureStored(s, id, qc);
    return mutate(real, patch);
  }

  if (scope === "following" && day.date > first) {
    // Split: this routine ends the day before; a copy starts on this day with the change.
    const routine = day.routine;
    const nextSort = s.data.tasks
      .filter((t) => (t.parentId ?? null) === (routine.parentId ?? null) && t.sort > routine.sort)
      .reduce<string | null>((a, t) => (a == null || t.sort < a ? t.sort : a), null);
    let sort: string;
    try {
      sort = generateKeyBetween(routine.sort, nextSort);
    } catch {
      sort = `${routine.sort}V`;
    }
    const split = splitRoutine(s.data.tasks, s.data.deps, routine.id, day.date, tz, newId, sort);
    const target = split.create.find((t) => t.id === split.idMap.get(templateId));
    if (target) Object.assign(target, templatePatch(target, patch, tz));
    await kedo.createRecords(s.data.project.id, split.create, split.createDeps);
    await kedo.updateTasks(split.updates as { id: Id; patch: TaskPatch }[]);
    return refresh(qc, s);
  }

  // All days: change the template, and the stored days from today on that aren't done.
  const template = s.data.tasks.find((t) => t.id === templateId);
  if (!template) return;
  const today = localDate(Math.floor(Date.now() / 60000), tz);
  const updates: { id: Id; patch: TaskPatch }[] = [{ id: templateId, patch: templatePatch(template, patch, tz) }];
  for (const [date, list] of p.stored.get(day.routine.id) ?? []) {
    if (date < today) continue;
    const stored: Day = { ...day, date, stored: true, root: list[0] as Task, tasks: list };
    const t = dayTaskFor(stored, templateId, parts);
    if (!t || t.doneAt != null) continue;
    updates.push({
      id: t.id,
      patch: patch.pinnedStart != null ? { ...patch, pinnedStart: onDate(date, patch.pinnedStart, tz) } : patch,
    });
  }
  await kedo.updateTasks(updates);
  return refresh(qc, s);
}

/** Deletes a day (adds a skip), this and following (ends the routine) or the whole routine. */
export async function deleteScoped(s: Scheduled, id: Id, scope: Scope, qc: QueryClient) {
  const found = dayOf(s, id);
  if (!found) return;
  const { day } = found;
  const routine = day.routine;
  const tz = s.data.project.timezone;
  const p = partition(s.data.tasks);
  const stored = [...(p.stored.get(routine.id)?.entries() ?? [])];
  if (scope === "all") await kedo.deleteTask(routine.id);
  else if (scope === "following") {
    const before = localDate(addLocalDays(onDate(day.date, 0, tz), -1, tz), tz);
    await kedo.deleteTasks(stored.filter(([d]) => d >= day.date).map(([, l]) => (l[0] as Task).id));
    await kedo.updateTask(routine.id, { repeatUntil: before });
  } else {
    if (day.stored) await kedo.deleteTask(day.root.id);
    await kedo.updateTask(routine.id, { skipDates: [...new Set([...routine.skipDates, day.date])].sort() });
  }
  return refresh(qc, s);
}

// ---------- the scope question ----------

interface ScopeAsk {
  open: { title: string; verb: string; resolve: (s: Scope | null) => void } | null;
  ask: (title: string, verb?: string) => Promise<Scope | null>;
}

/** "Change only this day, this and following days, or all days?" */
export const useScope = create<ScopeAsk>((set) => ({
  open: null,
  ask: (title, verb = "Change") =>
    new Promise((resolve) =>
      set({
        open: {
          title,
          verb,
          resolve: (s) => {
            set({ open: null });
            resolve(s);
          },
        },
      }),
    ),
}));

const dayLabel = (_s: Scheduled, date: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(
    new Date(`${date}T12:00:00Z`),
  );

/**
 * Edits that know about routine days: for a day's task, `update` asks the scope
 * (not for ticks and done) and `remove` asks which days to delete; anything
 * else goes to `fallback`. `ensure` stores a computed day before timers/logs.
 */
export function useDayEdit(s: Scheduled | null, qc: QueryClient, mutate: (id: Id, patch: TaskPatch) => void) {
  const ask = (title: string, verb?: string) => useScope.getState().ask(title, verb);
  return {
    ensure: (id: Id) => (s ? ensureStored(s, id, qc) : Promise.resolve(id)),
    async update(id: Id, patch: TaskPatch, fallback: () => void) {
      const f = s ? dayOf(s, id) : null;
      if (!s || !f) return fallback();
      const scope = isDayOnly(f.task, patch)
        ? "day"
        : await ask(`Change “${f.task.name}” of ${dayLabel(s, f.day.date)}?`);
      if (scope) await applyScoped(s, id, patch, scope, qc, mutate);
    },
    async remove(id: Id, fallback: () => void) {
      const f = s ? dayOf(s, id) : null;
      if (!s || !f) return fallback();
      const scope = await ask(`Delete “${f.day.routine.name}” of ${dayLabel(s, f.day.date)}?`, "Delete");
      if (
        scope === "all" &&
        !(await confirmBox(`Delete the routine “${f.day.routine.name}” and all its days?`, {
          ok: "Delete",
          danger: true,
        }))
      )
        return;
      if (scope) await deleteScoped(s, id, scope, qc);
    },
  };
}
