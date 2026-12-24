// Project data: load, live updates, scheduling, write-back and mutations.
import type { LogPatch, ProjectData, TaskPatch } from "@kedo/client";
import {
  allDays,
  buildTree,
  CycleError,
  changedTimes,
  type Dependency,
  dayTaskFor,
  flatten,
  partition,
  routineUpkeep,
  type ScheduleResult,
  schedule,
  startOfLocalDay,
  type Task,
  type TimeLog,
  wbsNumbers,
} from "@kedo/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { amountSoFar, recordAmountOnStop } from "./amount";
import { kedo, qk } from "./kedo";
import { isCollapsed, shownBy } from "./store";

export const projectKey = (id: string) => ["project", id] as const;
export const runningKey = ["running"] as const;
/** Key of the task/link mutations of a project. */
const tasksKey = (id: string) => ["tasks", id] as const;

export function useProjectData(projectId: string) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: projectKey(projectId), queryFn: () => kedo.loadProject(projectId) });

  // Live updates (other windows, other people, the CLI): refetch, debounced.
  useEffect(() => {
    let off: (() => Promise<void>) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    kedo
      .subscribeProject(projectId, () => {
        clearTimeout(timer);
        const fire = () => {
          // Not while edits are being saved: a fetch then could return data from
          // before them and undo them on screen. Their own events refetch after.
          if (qc.isMutating({ mutationKey: tasksKey(projectId) })) {
            timer = setTimeout(fire, 300);
            return;
          }
          void qc.invalidateQueries({ queryKey: projectKey(projectId) });
          void qc.invalidateQueries({ queryKey: runningKey });
        };
        timer = setTimeout(fire, 300);
      })
      .then((unsub) => {
        if (cancelled) void unsub();
        else off = unsub;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      clearTimeout(timer);
      void off?.();
    };
  }, [projectId, qc]);

  return query;
}

export interface Row {
  task: Task;
  wbs: string;
  depth: number;
  summary: boolean;
  hasChildren: boolean;
}

export interface Scheduled {
  data: ProjectData;
  projectStart: number;
  /** All tasks in grid order. */
  ordered: Row[];
  /** Visible rows (collapsed parents hide their subtree). */
  rows: Row[];
  byId: Map<string, Task>;
  wbs: Map<string, string>;
  result: ScheduleResult | null;
  cycle: string[] | null;
  /** Routines and their parts: the next day's times (from now), for the list. */
  next: Map<string, { start: number; end: number }>;
  /** Parts that end after their routine's day does (its duration). */
  overrun: Set<string>;
}

/** Runs the engine over the loaded data. */
export function useScheduled(
  data: ProjectData | undefined,
  collapsed: Record<string, boolean>,
  /** People switched off in the sidebar ("" = nobody): their tasks leave the rows. */
  hiddenPeople: readonly string[] = [],
  /** Tags switched off ("" = No tag), the same way. */
  hiddenTags: readonly string[] = [],
): Scheduled | null {
  return useMemo(() => {
    if (!data) return null;
    const { project, tasks, deps } = data;
    const projectStart = project.startAt ?? startOfLocalDay(Math.floor(Date.now() / 60000), project.timezone);
    // Routines v2: stored days aren't rows (they show on their routine's row and
    // in the Calendar); the schedule covers the plan, not routines or their parts.
    const p = partition(tasks);
    const storedIds = new Set([...p.stored.values()].flatMap((m) => [...m.values()].flat().map((t) => t.id)));
    const tree = buildTree(tasks.filter((t) => !storedIds.has(t.id)));
    const wbs = wbsNumbers(tree);
    const depth = new Map<string, number>();
    const ordered: Row[] = flatten(tree).map((task) => {
      const d = task.parentId && depth.has(task.parentId) ? (depth.get(task.parentId) as number) + 1 : 0;
      depth.set(task.id, d);
      const hasChildren = (tree.children.get(task.id)?.length ?? 0) > 0;
      return { task, wbs: wbs.get(task.id) ?? "", depth: d, summary: hasChildren, hasChildren };
    });
    // People filter: a task shows when someone on it is shown (or, with nobody on it,
    // when "Nobody" is); a group shows when any of its subtasks does.
    const filtering = hiddenPeople.length > 0 || hiddenTags.length > 0;
    const shown = shownBy(hiddenPeople, hiddenTags);
    const kept = new Set<string>();
    if (filtering)
      for (const r of [...ordered].reverse()) {
        const mine = shown(r.task);
        const kid = (tree.children.get(r.task.id) ?? []).some((c) => kept.has(c.id));
        if (r.hasChildren ? kid : mine) kept.add(r.task.id);
      }
    const hidden = new Set<string>();
    const rows = ordered.filter((r) => {
      if (filtering && !kept.has(r.task.id)) return false;
      const parent = r.task.parentId ? tree.byId.get(r.task.parentId) : undefined;
      if (parent && (hidden.has(parent.id) || isCollapsed(collapsed, parent))) {
        hidden.add(r.task.id);
        return false;
      }
      return true;
    });
    let result: ScheduleResult | null = null;
    let cycle: string[] | null = null;
    try {
      // Anytime tasks are logged when they happen, never planned.
      const plan = p.plan.filter((t) => !t.anytime);
      const planIds = new Set(plan.map((t) => t.id));
      result = schedule({
        projectStart,
        tasks: plan,
        deps: deps.filter((d) => planIds.has(d.predId) && planIds.has(d.succId)),
      });
    } catch (e) {
      if (e instanceof CycleError) cycle = e.taskIds;
      else throw e;
    }
    // Each routine's and part's next day (today's if not over yet), shown in the list.
    const next = new Map<string, { start: number; end: number }>();
    const overrun = new Set<string>();
    if (p.routines.length) {
      const now = Math.floor(Date.now() / 60000);
      const from = startOfLocalDay(now, project.timezone);
      for (const d of allDays(tasks, deps, from, from + 62 * 1440, project.timezone)) {
        const parts = p.parts.get(d.routine.id) ?? [];
        const dayEnd = d.times.get(d.root.id)?.end;
        for (const id of [d.routine.id, ...parts.map((t) => t.id)]) {
          const t = dayTaskFor(d, id, parts);
          const tt = t ? d.times.get(t.id) : undefined;
          if (tt && dayEnd != null && id !== d.routine.id && tt.end > dayEnd) overrun.add(id);
          const had = next.get(id);
          if (tt && tt.end > now && (!had || tt.start < had.start)) next.set(id, { start: tt.start, end: tt.end });
        }
      }
    }
    return {
      data,
      projectStart,
      ordered,
      rows,
      byId: new Map(tasks.map((t) => [t.id, t])),
      wbs,
      result,
      cycle,
      next,
      overrun,
    };
  }, [data, collapsed, hiddenPeople, hiddenTags]);
}

/** Persists computed start/end when they differ from the stored cache. */
export function useWriteBack(projectId: string, s: Scheduled | null) {
  const qc = useQueryClient();
  const inflight = useRef(false);
  // Routines v2: keep each routine's feed rule and stored days' dates current.
  const upkeepBusy = useRef(false);
  useEffect(() => {
    if (!s || upkeepBusy.current) return;
    const upkeep = routineUpkeep(s.data.tasks, s.data.project.timezone);
    if (!upkeep.length) return;
    upkeepBusy.current = true;
    const byId = new Map(upkeep.map((u) => [u.id, u]));
    qc.setQueryData<ProjectData>(projectKey(projectId), (old) =>
      old
        ? {
            ...old,
            tasks: old.tasks.map((t) => {
              const u = byId.get(t.id);
              return u
                ? {
                    ...t,
                    icsRrule: u.icsRrule ?? t.icsRrule,
                    icsDtstart: u.icsDtstart ?? t.icsDtstart,
                    occursOn: u.occursOn ?? t.occursOn,
                  }
                : t;
            }),
          }
        : old,
    );
    kedo
      .writeRoutineFields(upkeep)
      .catch(() => {})
      .finally(() => {
        upkeepBusy.current = false;
      });
  }, [s, projectId, qc]);
  useEffect(() => {
    if (!s?.result || inflight.current) return;
    const updates = changedTimes(s.data.tasks, s.result);
    if (updates.length === 0) return;
    inflight.current = true;
    const byId = new Map(updates.map((u) => [u.id, u]));
    // Update the cache first so the next render sees no diff.
    qc.setQueryData<ProjectData>(projectKey(projectId), (old) =>
      old
        ? {
            ...old,
            tasks: old.tasks.map((t) => {
              const u = byId.get(t.id);
              return u ? { ...t, start: u.start, end: u.end } : t;
            }),
          }
        : old,
    );
    kedo
      .writeTimes(updates)
      .catch((e) => console.error("write-back failed", e))
      .finally(() => {
        inflight.current = false;
      });
  }, [s, projectId, qc]);
}

// ---------- mutations ----------

function patchCache(qc: ReturnType<typeof useQueryClient>, projectId: string, f: (d: ProjectData) => ProjectData) {
  qc.setQueryData<ProjectData>(projectKey(projectId), (old) => (old ? f(old) : old));
}

export function useTaskMutations(projectId: string) {
  const qc = useQueryClient();
  const refetch = () => qc.invalidateQueries({ queryKey: projectKey(projectId) });
  // One at a time, in order: two quick edits of the same task (outdent, then
  // indent) could otherwise reach the server in the wrong order, and an earlier
  // reply could overwrite a newer change on screen.
  const scope = { id: `tasks:${projectId}` };
  const mutationKey = tasksKey(projectId);
  // Optimistic change: first cancel a fetch in flight, whose older data would
  // otherwise land on top of it (quick Outdent then Indent acted on stale rows).
  const optimistic = async (f: (d: ProjectData) => ProjectData) => {
    await qc.cancelQueries({ queryKey: projectKey(projectId) });
    patchCache(qc, projectId, f);
  };

  const create = useMutation({
    scope,
    mutationKey,
    mutationFn: (patch: TaskPatch & { name: string; sort: string }) => kedo.createTask(projectId, patch),
    onSuccess: (task) => patchCache(qc, projectId, (d) => ({ ...d, tasks: [...d.tasks, task] })),
    onError: refetch,
  });

  const update = useMutation({
    scope,
    mutationKey,
    mutationFn: ({ id, patch }: { id: string; patch: TaskPatch }) => kedo.updateTask(id, patch),
    onMutate: ({ id, patch }) =>
      optimistic((d) => ({ ...d, tasks: d.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) })),
    onSuccess: (task) =>
      patchCache(qc, projectId, (d) => ({
        ...d,
        // Keep the locally computed start/end; the server copy may be stale.
        tasks: d.tasks.map((t) => (t.id === task.id ? { ...task, start: t.start, end: t.end } : t)),
      })),
    onError: refetch,
  });

  const remove = useMutation({
    scope,
    mutationKey,
    mutationFn: (id: string) => kedo.deleteTask(id),
    onMutate: (id) =>
      optimistic((d) => {
        // Children are deleted by cascade on the server; mirror it locally.
        const gone = new Set([id]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const t of d.tasks)
            if (t.parentId && gone.has(t.parentId) && !gone.has(t.id)) {
              gone.add(t.id);
              grew = true;
            }
        }
        return {
          ...d,
          tasks: d.tasks.filter((t) => !gone.has(t.id)),
          deps: d.deps.filter((x) => !gone.has(x.predId) && !gone.has(x.succId)),
        };
      }),
    onError: refetch,
  });

  const createDep = useMutation({
    scope,
    mutationKey,
    mutationFn: (dep: Pick<Dependency, "predId" | "succId" | "type" | "lagMin">) => kedo.createDep(projectId, dep),
    onSuccess: (dep) => patchCache(qc, projectId, (d) => ({ ...d, deps: [...d.deps, dep] })),
    onError: refetch,
  });

  const updateDep = useMutation({
    scope,
    mutationKey,
    mutationFn: ({ id, patch }: { id: string; patch: Partial<Pick<Dependency, "type" | "lagMin">> }) =>
      kedo.updateDep(id, patch),
    onMutate: ({ id, patch }) =>
      optimistic((d) => ({ ...d, deps: d.deps.map((x) => (x.id === id ? { ...x, ...patch } : x)) })),
    onError: refetch,
  });

  const removeDep = useMutation({
    scope,
    mutationKey,
    mutationFn: (id: string) => kedo.deleteDep(id),
    onMutate: (id) => optimistic((d) => ({ ...d, deps: d.deps.filter((x) => x.id !== id) })),
    onError: refetch,
  });

  return { create, update, remove, createDep, updateDep, removeDep };
}

export function useTags() {
  return useQuery({ queryKey: qk.tags, queryFn: () => kedo.listTags() });
}

// ---------- time logs ----------

/** Running timers of the signed-in user, across all projects. */
export function useRunning() {
  return useQuery({ queryKey: runningKey, queryFn: () => kedo.listRunning(), refetchInterval: 60_000 });
}

export function useLogMutations(projectId: string) {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: projectKey(projectId) });
    void qc.invalidateQueries({ queryKey: runningKey });
  };
  const setLogs = (f: (logs: TimeLog[]) => TimeLog[]) => patchCache(qc, projectId, (d) => ({ ...d, logs: f(d.logs) }));

  const start = useMutation({
    mutationFn: ({ taskId, personId }: { taskId: string; personId: string | null }) =>
      kedo.startTimer(taskId, personId, Math.floor(Date.now() / 60000)),
    onSettled: refresh,
  });

  /**
   * Stops a timer, now (or at `at`). One logged as a tracker with a unit (Feed,
   * ml) asks how much; the amount (or null) is the result.
   */
  const stop = useMutation({
    mutationFn: async ({ id, at }: { id: string; at?: number }) => {
      const log = await kedo.updateLog(id, { endedAt: at ?? Math.floor(Date.now() / 60000) });
      const d = qc.getQueryData<ProjectData>(projectKey(projectId));
      const task = d?.tasks.find((t) => t.id === log.taskId);
      return recordAmountOnStop(log, task, task ? amountSoFar(task, d?.amounts) : 0);
    },
    onSettled: refresh,
  });

  const add = useMutation({
    mutationFn: (input: { taskId: string; personId: string | null; startedAt: number; endedAt: number }) =>
      kedo.createLog(input),
    onSuccess: (log) => setLogs((l) => [...l, log]),
    onSettled: refresh,
  });

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: LogPatch }) => kedo.updateLog(id, patch),
    onMutate: ({ id, patch }) => setLogs((l) => l.map((x) => (x.id === id ? { ...x, ...patch } : x))),
    onSettled: refresh,
  });

  const remove = useMutation({
    mutationFn: (id: string) => kedo.deleteLog(id),
    onMutate: (id) => setLogs((l) => l.filter((x) => x.id !== id)),
    onSettled: refresh,
  });

  return { start, stop, add, update, remove };
}
export type LogMutations = ReturnType<typeof useLogMutations>;

/** Actual minutes logged on each task (running timers count up to `now`). */
export function actualByTask(logs: readonly TimeLog[], now: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of logs) out.set(l.taskId, (out.get(l.taskId) ?? 0) + Math.max(0, (l.endedAt ?? now) - l.startedAt));
  return out;
}
