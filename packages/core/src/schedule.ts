// The scheduling engine.
//
// Pure function: (project start, tasks, dependencies) → computed times,
// slack/critical path, violations (manual tasks breaking links) and per-person
// overlaps. Time is in epoch minutes; durations in minutes; no calendars.
import { ancestors, buildTree, flatten } from "./tree";
import { assigneesOf, type Dependency, type DepType, type EpochMin, type Id, type Task } from "./types";

export type SchedTask = Pick<
  Task,
  "id" | "parentId" | "sort" | "kind" | "mode" | "durationMin" | "pinnedStart" | "assigneeId" | "start" | "end"
> & { skipped?: boolean; assigneeIds?: Id[] };
export type SchedDep = Pick<Dependency, "id" | "predId" | "succId" | "type" | "lagMin">;

export interface ScheduleInput {
  projectStart: EpochMin;
  tasks: readonly SchedTask[];
  deps: readonly SchedDep[];
}

export interface TaskTimes {
  start: EpochMin;
  end: EpochMin;
  lateStart: EpochMin;
  lateEnd: EpochMin;
  /** Minutes the task can slip without moving the project finish. Summaries: min of children. */
  slack: number;
  critical: boolean;
  summary: boolean;
}

/** A manual task that starts before one of its links allows. */
export interface Violation {
  depId: Id;
  predId: Id;
  /** The (leaf) task that is too early — the link's successor or one of its descendants. */
  taskId: Id;
  type: DepType;
  /** Earliest start the link allows. */
  allowedStart: EpochMin;
  actualStart: EpochMin;
  /** How many minutes too early. */
  by: number;
}

/** Two tasks of the same person that run at the same time. */
export interface Overlap {
  personId: Id;
  a: Id;
  b: Id;
  from: EpochMin;
  to: EpochMin;
}

export interface ScheduleResult {
  times: Map<Id, TaskTimes>;
  /** Latest end of all tasks (projectStart when empty). */
  finish: EpochMin;
  violations: Violation[];
  overlaps: Overlap[];
}

export class CycleError extends Error {
  constructor(readonly taskIds: Id[]) {
    super(`Dependency cycle between tasks: ${taskIds.join(", ")}`);
    this.name = "CycleError";
  }
}

interface Link {
  dep: SchedDep;
  pred: Id;
  succLeaf: Id;
}

interface Graph {
  order: Id[];
  leaves: Set<Id>;
  incoming: Map<Id, Link[]>; // by successor leaf
  outgoing: Map<Id, Link[]>; // by predecessor (leaf or summary)
}

function buildGraph(tasks: readonly SchedTask[], deps: readonly SchedDep[]): Graph {
  const tree = buildTree(tasks);
  const rows = flatten(tree); // deterministic base order
  const leaves = new Set(rows.filter((t) => !tree.children.get(t.id)?.length).map((t) => t.id));

  const leafDescendants = (id: Id): Id[] => {
    if (leaves.has(id)) return [id];
    return (tree.children.get(id) ?? []).flatMap((c) => leafDescendants(c.id));
  };

  const edges = new Map<Id, Id[]>(rows.map((t) => [t.id, []]));
  const indeg = new Map<Id, number>(rows.map((t) => [t.id, 0]));
  const addEdge = (from: Id, to: Id) => {
    edges.get(from)?.push(to);
    indeg.set(to, (indeg.get(to) ?? 0) + 1);
  };

  // Rollup: a summary is computed after its children.
  for (const t of rows) {
    const parent = t.parentId && tree.byId.has(t.parentId) ? t.parentId : null;
    if (parent) addEdge(t.id, parent);
  }

  const incoming = new Map<Id, Link[]>();
  const outgoing = new Map<Id, Link[]>();
  for (const dep of deps) {
    if (!tree.byId.has(dep.predId) || !tree.byId.has(dep.succId)) continue;
    // A link into a summary constrains every leaf under it.
    for (const succLeaf of leafDescendants(dep.succId)) {
      const link = { dep, pred: dep.predId, succLeaf };
      addEdge(dep.predId, succLeaf);
      incoming.set(succLeaf, [...(incoming.get(succLeaf) ?? []), link]);
      outgoing.set(dep.predId, [...(outgoing.get(dep.predId) ?? []), link]);
    }
  }

  // Kahn's algorithm, seeded and drained in row order for stable output.
  const order: Id[] = [];
  const queue = rows.filter((t) => indeg.get(t.id) === 0).map((t) => t.id);
  while (queue.length) {
    const id = queue.shift() as Id;
    order.push(id);
    for (const next of edges.get(id) ?? []) {
      const d = (indeg.get(next) ?? 0) - 1;
      indeg.set(next, d);
      if (d === 0) queue.push(next);
    }
  }
  if (order.length < rows.length) {
    const done = new Set(order);
    throw new CycleError(rows.filter((t) => !done.has(t.id)).map((t) => t.id));
  }
  return { order, leaves, incoming, outgoing };
}

/** Earliest start a link allows for a successor of duration `dur`. */
function allowedStart(type: DepType, lag: number, pred: { start: number; end: number }, dur: number): number {
  switch (type) {
    case "FS":
      return pred.end + lag;
    case "SS":
      return pred.start + lag;
    case "FF":
      return pred.end + lag - dur;
    case "SF":
      return pred.start + lag - dur;
  }
}

export function schedule({ projectStart, tasks: given, deps }: ScheduleInput): ScheduleResult {
  // A skipped (optional) task takes no time where its own links would put it, so its
  // successors wait only for its predecessors. It keeps its links.
  const tasks = given.map((t) => (t.skipped ? { ...t, durationMin: 0, mode: "auto" as const, pinnedStart: null } : t));
  const g = buildGraph(tasks, deps);
  const tree = buildTree(tasks);
  const byId = tree.byId;
  const early = new Map<Id, { start: number; end: number }>();
  const violations: Violation[] = [];

  // ---- forward pass ----
  for (const id of g.order) {
    const t = byId.get(id) as SchedTask;
    if (!g.leaves.has(id)) {
      const kids = (tree.children.get(id) ?? []).map((c) => early.get(c.id) as { start: number; end: number });
      early.set(id, { start: Math.min(...kids.map((k) => k.start)), end: Math.max(...kids.map((k) => k.end)) });
      continue;
    }
    const dur = t.kind === "milestone" ? 0 : Math.max(0, t.durationMin);
    // "Start no earlier than": the project start, this task's pin (auto) and any pinned ancestor.
    let floor = projectStart;
    for (const a of ancestors(tree, id)) {
      const pin = byId.get(a)?.pinnedStart;
      if (pin != null) floor = Math.max(floor, pin);
    }
    const links = (g.incoming.get(id) ?? []).map((l) => ({
      l,
      at: allowedStart(l.dep.type, l.dep.lagMin, early.get(l.pred) as { start: number; end: number }, dur),
    }));
    let start: number;
    if (t.mode === "manual" && t.pinnedStart != null) {
      start = t.pinnedStart;
      for (const { l, at } of links) {
        if (at > start) {
          violations.push({
            depId: l.dep.id,
            predId: l.pred,
            taskId: id,
            type: l.dep.type,
            allowedStart: at,
            actualStart: start,
            by: at - start,
          });
        }
      }
    } else {
      // Auto, or manual without a pin yet (behaves as auto until pinned).
      if (t.pinnedStart != null) floor = Math.max(floor, t.pinnedStart);
      start = Math.max(floor, ...links.map((x) => x.at));
    }
    early.set(id, { start, end: start + dur });
  }

  let finish = projectStart;
  for (const e of early.values()) finish = Math.max(finish, e.end);

  // ---- backward pass ----
  // lateEnd caps: project finish, the parent's lateEnd, and each outgoing link.
  // Start-type links (SS/SF) out of a summary only bind the children that start
  // with it (they define the summary's start).
  const late = new Map<Id, { start: number; end: number; startCap: number }>();
  for (let i = g.order.length - 1; i >= 0; i--) {
    const id = g.order[i] as Id;
    const t = byId.get(id) as SchedTask;
    const e = early.get(id) as { start: number; end: number };
    const span = e.end - e.start;
    let lateEnd = finish;
    let startCap = Number.POSITIVE_INFINITY;

    const parentId = t.parentId && byId.has(t.parentId) ? t.parentId : null;
    if (parentId) {
      const p = late.get(parentId) as { end: number; startCap: number };
      const pe = early.get(parentId) as { start: number };
      lateEnd = Math.min(lateEnd, p.end);
      if (e.start === pe.start) startCap = Math.min(startCap, p.startCap);
    }
    for (const l of g.outgoing.get(id) ?? []) {
      const s = late.get(l.succLeaf) as { start: number; end: number };
      const lag = l.dep.lagMin;
      switch (l.dep.type) {
        case "FS":
          lateEnd = Math.min(lateEnd, s.start - lag);
          break;
        case "FF":
          lateEnd = Math.min(lateEnd, s.end - lag);
          break;
        case "SS":
          startCap = Math.min(startCap, s.start - lag);
          break;
        case "SF":
          startCap = Math.min(startCap, s.end - lag);
          break;
      }
    }
    if (g.leaves.has(id)) {
      lateEnd = Math.min(lateEnd, startCap + span);
      late.set(id, { start: lateEnd - span, end: lateEnd, startCap });
    } else {
      // Keep the summary's end cap free of startCap so later-starting children aren't over-constrained.
      late.set(id, { start: Math.min(lateEnd - span, startCap), end: lateEnd, startCap });
    }
  }

  // ---- assemble ----
  const times = new Map<Id, TaskTimes>();
  for (const id of g.order) {
    const e = early.get(id) as { start: number; end: number };
    const l = late.get(id) as { start: number; end: number };
    times.set(id, {
      start: e.start,
      end: e.end,
      lateStart: l.start,
      lateEnd: l.end,
      slack: l.start - e.start,
      critical: false,
      summary: !g.leaves.has(id),
    });
  }
  // Summaries report the tightest child; children come before parents in `order`.
  for (const id of g.order) {
    const tt = times.get(id) as TaskTimes;
    if (tt.summary) {
      tt.slack = Math.min(...(tree.children.get(id) ?? []).map((c) => (times.get(c.id) as TaskTimes).slack));
    }
    tt.critical = tt.slack <= 0;
  }

  return { times, finish, violations, overlaps: findOverlaps(tasks, g.leaves, early) };
}

/**
 * A manual task without a start is "unscheduled": it waits in the Inbox. The
 * engine still places it like an auto task (so links and roll-ups work), but it
 * is never flagged as an overlap.
 */
export const isUnscheduled = (t: Pick<SchedTask, "mode" | "pinnedStart">): boolean =>
  t.mode === "manual" && t.pinnedStart == null;

function findOverlaps(
  tasks: readonly SchedTask[],
  leaves: Set<Id>,
  early: Map<Id, { start: number; end: number }>,
): Overlap[] {
  const byPerson = new Map<Id, { id: Id; start: number; end: number }[]>();
  for (const t of tasks) {
    const e = early.get(t.id);
    if (!leaves.has(t.id) || !e || e.end <= e.start || isUnscheduled(t)) continue;
    // Each person on the task is busy for all of it.
    for (const p of assigneesOf(t)) byPerson.set(p, [...(byPerson.get(p) ?? []), { id: t.id, ...e }]);
  }
  const out: Overlap[] = [];
  for (const [personId, list] of byPerson) {
    list.sort((x, y) => x.start - y.start || x.end - y.end);
    for (let i = 0; i < list.length; i++) {
      const a = list[i] as { id: Id; start: number; end: number };
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j] as { id: Id; start: number; end: number };
        if (b.start >= a.end) break;
        out.push({ personId, a: a.id, b: b.id, from: b.start, to: Math.min(a.end, b.end) });
      }
    }
  }
  return out;
}

/** Null when linking pred → succ is fine; otherwise the tasks that would form a cycle. */
export function linkCycle(tasks: readonly SchedTask[], deps: readonly SchedDep[], link: SchedDep): Id[] | null {
  try {
    buildGraph(tasks, [...deps, link]);
    return null;
  } catch (e) {
    if (e instanceof CycleError) return e.taskIds;
    throw e;
  }
}

/** Tasks whose cached start/end differ from the computed ones — what to write back. */
export function changedTimes(
  tasks: readonly SchedTask[],
  result: ScheduleResult,
): { id: Id; start: EpochMin; end: EpochMin }[] {
  const out: { id: Id; start: EpochMin; end: EpochMin }[] = [];
  for (const t of tasks) {
    const tt = result.times.get(t.id);
    if (tt && (tt.start !== t.start || tt.end !== t.end)) out.push({ id: t.id, start: tt.start, end: tt.end });
  }
  return out;
}
