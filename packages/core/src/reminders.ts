// Reminders: when the ones set on tasks and trackers are due. A task's: its
// remindMin before it starts, unless it's done (for a person: only theirs, or
// a task assigned to nobody). A tracker's: its remindAfterMin after its last
// entry. Only those due after `now` and by `until`, soonest first; a device
// schedules them (and a server may send them later).
import type { Entry, EpochMin, Id, Tracker } from "./types";

export interface ReminderTask {
  id: Id;
  projectId: Id;
  name: string;
  start: EpochMin;
  remindMin?: number | null;
  done: boolean;
  assigneeIds: readonly Id[];
}

export type Reminder =
  | {
      kind: "task";
      key: string;
      at: EpochMin;
      taskId: Id;
      projectId: Id;
      name: string;
      start: EpochMin;
      before: number;
    }
  | { kind: "tracker"; key: string; at: EpochMin; trackerId: Id; name: string; icon: string; last: EpochMin };

export function dueReminders(input: {
  tasks: readonly ReminderTask[];
  trackers: readonly Tracker[];
  entries: readonly Pick<Entry, "trackerId" | "at">[];
  now: EpochMin;
  until: EpochMin;
  /** Only this person's tasks (and those assigned to nobody); null: everyone's. */
  person: Id | null;
}): Reminder[] {
  const { now, until, person } = input;
  const out: Reminder[] = [];
  const seen = new Set<string>();
  for (const t of input.tasks) {
    if (t.remindMin == null || t.done) continue;
    if (person && t.assigneeIds.length && !t.assigneeIds.includes(person)) continue;
    const at = t.start - t.remindMin;
    const key = `task:${t.projectId}/${t.id}@${t.start}`;
    if (at <= now || at > until || seen.has(key)) continue;
    seen.add(key);
    out.push({
      kind: "task",
      key,
      at,
      taskId: t.id,
      projectId: t.projectId,
      name: t.name,
      start: t.start,
      before: t.remindMin,
    });
  }
  for (const tr of input.trackers) {
    if (tr.remindAfterMin == null) continue;
    let last: EpochMin | null = null;
    for (const e of input.entries)
      if (e.trackerId === tr.id && e.at <= now && (last == null || e.at > last)) last = e.at;
    if (last == null) continue;
    const at = last + tr.remindAfterMin;
    if (at <= now || at > until) continue;
    out.push({
      kind: "tracker",
      key: `tracker:${tr.id}@${last}`,
      at,
      trackerId: tr.id,
      name: tr.name,
      icon: tr.icon,
      last,
    });
  }
  return out.sort((a, b) => a.at - b.at);
}
