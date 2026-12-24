// Moving a plan by whole days: fixed starts keep their
// time of day; what already happened (done dates, used routine days, time logs)
// moves only when asked.
import type { PlanDoc } from "./plan";
import { localParts, zonedEpoch } from "./time";
import type { EpochMin, Id, Task, TimeLog } from "./types";

/** The same wall-clock time `days` local days later (DST-safe). */
export function shiftDays(t: EpochMin, days: number, timeZone: string): EpochMin {
  if (!days) return t;
  const p = localParts(t, timeZone);
  return zonedEpoch(p.year, p.month, p.day + days, p.hour, p.minute, timeZone);
}

/** "YYYY-MM-DD" moved by `days`. */
export function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days)).toISOString().slice(0, 10);
}

/** Local calendar days from `from` to `to` (0 on the same day). */
export function dayDelta(from: EpochMin, to: EpochMin, timeZone: string): number {
  const a = localParts(from, timeZone);
  const b = localParts(to, timeZone);
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000);
}

export interface ShiftOptions {
  /** Fixed starts of the plan and routines (and a routine's last day). */
  fixed: boolean;
  /** What already happened: done dates, used routine days, skipped days, time logs. */
  history: boolean;
}

export type ShiftTaskPatch = Partial<Pick<Task, "pinnedStart" | "doneAt" | "repeatUntil" | "skipDates" | "occursOn">>;

/** The changes that move a project's tasks and logs by `days`. */
export function shiftProject(
  tasks: readonly Task[],
  logs: readonly TimeLog[],
  days: number,
  timeZone: string,
  opts: ShiftOptions,
): { tasks: { id: Id; patch: ShiftTaskPatch }[]; logs: { id: Id; startedAt: EpochMin; endedAt: EpochMin | null }[] } {
  if (!days || (!opts.fixed && !opts.history)) return { tasks: [], logs: [] };
  const byId = new Map(tasks.map((t) => [t.id, t]));
  // A stored routine day, or a task inside one: it's history.
  const historic = (t: Task): boolean => {
    for (let x: Task | undefined = t; x; x = x.parentId ? byId.get(x.parentId) : undefined)
      if (x.occurrenceOf) return true;
    return false;
  };
  const out: { id: Id; patch: ShiftTaskPatch }[] = [];
  for (const t of tasks) {
    const patch: ShiftTaskPatch = {};
    const past = historic(t);
    if (t.pinnedStart != null && (past ? opts.history : opts.fixed))
      patch.pinnedStart = shiftDays(t.pinnedStart, days, timeZone);
    if (past && opts.history && t.occursOn) patch.occursOn = shiftDate(t.occursOn, days);
    if (opts.fixed && t.repeat && t.repeatUntil) patch.repeatUntil = shiftDate(t.repeatUntil, days);
    if (opts.history && t.skipDates.length) patch.skipDates = t.skipDates.map((d) => shiftDate(d, days));
    if (opts.history && t.doneAt != null) patch.doneAt = shiftDays(t.doneAt, days, timeZone);
    if (Object.keys(patch).length) out.push({ id: t.id, patch });
  }
  const movedLogs = opts.history
    ? logs.map((l) => ({
        id: l.id,
        startedAt: shiftDays(l.startedAt, days, timeZone),
        endedAt: l.endedAt == null ? null : shiftDays(l.endedAt, days, timeZone),
      }))
    : [];
  return { tasks: out, logs: movedLogs };
}

/** A plan file moved by `days`: the start, fixed starts, done dates and routine dates. */
export function shiftPlanDoc(doc: PlanDoc, days: number): PlanDoc {
  if (!days) return doc;
  const tz = doc.project.timezone;
  const at = (t: EpochMin | null) => (t == null ? null : shiftDays(t, days, tz));
  return {
    ...doc,
    project: { ...doc.project, startAt: at(doc.project.startAt) },
    tasks: doc.tasks.map((t) => ({
      ...t,
      pinnedStart: at(t.pinnedStart),
      doneAt: at(t.doneAt),
      repeatUntil: t.repeatUntil ? shiftDate(t.repeatUntil, days) : t.repeatUntil,
      skipDates: t.skipDates.map((d) => shiftDate(d, days)),
    })),
  };
}
