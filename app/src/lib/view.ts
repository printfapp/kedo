// Everything a project view needs: data, schedule, people/tags, mutations and
// the common task actions. Shared by the Gantt and Calendar views.
import type { TaskPatch } from "@kedo/client";
import {
  CycleError,
  type Dependency,
  type DepType,
  durationToken,
  linkCycle,
  linksAfterDelete,
  parseDurationToken,
  partition,
  schedule,
  type Task,
} from "@kedo/core";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { amountSoFar, recordAmountOnDone } from "./amount";
import { confirmBox } from "./ask";
import { askChoice } from "./choice";
import { dayOf, useDayEdit } from "./days";
import { usePeople } from "./kedo";
import { sortAfter } from "./ops";
import {
  projectKey,
  useLogMutations,
  useProjectData,
  useScheduled,
  useTags,
  useTaskMutations,
  useWriteBack,
} from "./project";
import { toast, useUi } from "./store";

/** A task's predecessors as the Gantt's "Depends on" cell shows them: "1.1, ss:3.2+10m". */
export function predsText(deps: readonly Dependency[], succId: string, wbs: ReadonlyMap<string, string>): string {
  return deps
    .filter((d) => d.succId === succId)
    .map((d) => {
      const type = d.type === "FS" ? "" : `${d.type.toLowerCase()}:`;
      const lag = d.lagMin === 0 ? "" : `${d.lagMin > 0 ? "+" : "-"}${durationToken(Math.abs(d.lagMin))}`;
      return `${type}${wbs.get(d.predId) ?? "?"}${lag}`;
    })
    .join(", ");
}

/** Parses a "Depends on" cell; refs are WBS numbers, keys or unique names. */
export function parsePreds(
  text: string,
  resolve: (ref: string) => string | null,
): { items: { predId: string; type: DepType; lagMin: number }[]; error: string | null } {
  const items: { predId: string; type: DepType; lagMin: number }[] = [];
  for (const part of text
    .split(/[,，;]+|\s+/u)
    .map((x) => x.trim().replace(/^>/, ""))
    .filter(Boolean)) {
    const m = /^(?:(fs|ss|ff|sf):)?(.+?)(?:([+-])(\d.*))?$/i.exec(part);
    const ref = m?.[2];
    if (!m || !ref) return { items, error: `Can't read “${part}”. Use 1.1, ss:1.2 or 1.3+10m.` };
    const lag = m[4] ? parseDurationToken(m[4]) : 0;
    if (lag == null) return { items, error: `Can't read the lag in “${part}”, e.g. +10m or -1h.` };
    const predId = resolve(ref);
    if (!predId) return { items, error: `No task “${ref}”.` };
    const dup = items.findIndex((i) => i.predId === predId);
    if (dup >= 0) items.splice(dup, 1);
    items.push({ predId, type: (m[1]?.toUpperCase() as DepType) ?? "FS", lagMin: m[3] === "-" ? -lag : lag });
  }
  return { items, error: null };
}

/** Routines and their parts: tasks that happen on every day of a routine. */
export function dailyIds(tasks: readonly Task[]): Set<string> {
  const { routines, parts } = partition(tasks);
  return new Set(routines.flatMap((r) => [r.id, ...(parts.get(r.id) ?? []).map((t) => t.id)]));
}

export function useProjectView(projectId: string) {
  const { data, isLoading, error } = useProjectData(projectId);
  const { data: people = [] } = usePeople();
  const { data: tags = [] } = useTags();
  const collapsed = useUi((u) => u.collapsed);
  const hiddenPeople = useUi((u) => u.hiddenPeople);
  const hiddenTags = useUi((u) => u.hiddenTags);
  const s = useScheduled(data, collapsed, hiddenPeople, hiddenTags);
  const m = useTaskMutations(projectId);
  const logs = useLogMutations(projectId);
  useWriteBack(projectId, s);

  const peopleMap = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const tagMap = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  const derived = useMemo(() => {
    const overlapIds = new Set<string>();
    const overlapRanges = new Map<string, { from: number; to: number }[]>();
    for (const o of s?.result?.overlaps ?? [])
      for (const id of [o.a, o.b]) {
        overlapIds.add(id);
        overlapRanges.set(id, [...(overlapRanges.get(id) ?? []), { from: o.from, to: o.to }]);
      }
    const violationIds = new Set(s?.result?.violations.map((v) => v.taskId));
    const violatedDeps = new Set(s?.result?.violations.map((v) => v.depId));
    return { overlapIds, overlapRanges, violationIds, violatedDeps };
  }, [s]);

  const qc = useQueryClient();
  const days = useDayEdit(s, qc, (id, patch) => m.update.mutate({ id, patch }));
  /** Edits a task; a routine's day asks This day / This and following / All days. */
  const update = (id: string, patch: TaskPatch) => {
    // Done on a task with a planned amount: ask how much first.
    const t = s?.byId.get(id);
    if (t && patch.doneAt != null && t.doneAt == null && t.planAmount != null) {
      // Then reload (for the amount's entry), but only once the change is
      // saved: a reload that started earlier could land after it and put the
      // task back to not done (Reports then counted it as not done).
      const reload = () => void qc.invalidateQueries({ queryKey: projectKey(projectId) });
      void recordAmountOnDone(t, patch.doneAt, amountSoFar(t, s?.data.amounts)).then(async (go) => {
        if (!go) return;
        let saving = false;
        await days.update(id, patch, () => {
          saving = true;
          m.update.mutate({ id, patch }, { onSettled: reload });
        });
        if (!saving) reload();
      });
      return;
    }
    void days.update(id, patch, () => m.update.mutate({ id, patch }));
  };

  const wouldCycle = (patched: Task[]) => {
    if (!s) return false;
    try {
      schedule({ projectStart: s.projectStart, tasks: patched, deps: s.data.deps });
      return false;
    } catch (e) {
      return e instanceof CycleError;
    }
  };

  const link = (predId: string, succId: string) => {
    if (!s) return;
    if (s.data.deps.some((d) => d.predId === predId && d.succId === succId))
      return toast("Those tasks are already linked.");
    // A routine (or its part) happens every day and a one-time task once: a link
    // between them has no day to apply to. Routines link to routines, per day.
    const daily = dailyIds(s.data.tasks);
    if (daily.has(predId) !== daily.has(succId))
      return toast(
        "A routine repeats and a one-time task doesn't, so they can't be linked. Link routines to routines.",
      );
    const dep = { id: "new", predId, succId, type: "FS" as const, lagMin: 0 };
    if (linkCycle(s.data.tasks, s.data.deps, dep))
      return toast("That link would make a loop (a task would wait for itself), so it wasn't added.");
    m.createDep.mutate(dep);
  };

  /** Replaces a task's predecessors with those typed in its "Depends on" cell. */
  const setPreds = (succId: string, text: string) => {
    if (!s) return;
    const wbsToId = new Map([...s.wbs].map(([id, n]) => [n, id]));
    const resolve = (ref: string) => {
      if (wbsToId.has(ref)) return wbsToId.get(ref) ?? null;
      const byKey = s.data.tasks.find((t) => t.key === ref);
      if (byKey) return byKey.id;
      const byName = s.data.tasks.filter((t) => t.name.toLowerCase() === ref.toLowerCase());
      return byName.length === 1 ? (byName[0]?.id ?? null) : null;
    };
    const { items, error } = parsePreds(text, resolve);
    if (error) return toast(error);
    if (items.some((i) => i.predId === succId)) return toast("A task can't wait for itself.");
    const daily = dailyIds(s.data.tasks);
    if (items.some((i) => daily.has(i.predId) !== daily.has(succId)))
      return toast(
        "A routine repeats and a one-time task doesn't, so they can't be linked. Link routines to routines.",
      );
    const old = s.data.deps.filter((d) => d.succId === succId);
    const kept = s.data.deps.filter((d) => d.succId !== succId);
    const next = items.map((i, n) => ({ id: `new${n}`, succId, ...i }));
    for (const d of next)
      if (linkCycle(s.data.tasks, [...kept, ...next.filter((x) => x !== d)], d))
        return toast("Those links would make a loop (a task would wait for itself), so nothing changed.");
    for (const d of old) {
      const same = items.find((i) => i.predId === d.predId);
      if (!same) m.removeDep.mutate(d.id);
      else if (same.type !== d.type || same.lagMin !== d.lagMin)
        m.updateDep.mutate({ id: d.id, patch: { type: same.type, lagMin: same.lagMin } });
    }
    for (const i of items) if (!old.some((d) => d.predId === i.predId)) m.createDep.mutate({ succId, ...i });
  };

  const reparent = (id: string, patch: { parentId: string | null; sort: string } | null) => {
    if (!s || !patch) return;
    const patched = s.data.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t));
    if (wouldCycle(patched)) return toast("Can't move it there: its links would make a loop.");
    update(id, patch);
  };

  /** Indents or outdents several tasks as one block (Tab with several rows picked). */
  const reparentMany = (list: { id: string; patch: { parentId: string | null; sort: string } }[]) => {
    if (!s || !list.length) return;
    const byId = new Map(list.map((x) => [x.id, x.patch]));
    const patched = s.data.tasks.map((t) => (byId.has(t.id) ? { ...t, ...byId.get(t.id) } : t));
    if (wouldCycle(patched)) return toast("Can't move them there: their links would make a loop.");
    for (const x of list) update(x.id, x.patch);
  };

  /**
   * Duplicates a task right below it: its fields (not done, ticks cleared), its
   * subtasks, the links among them, and the links it waits for. Gives the copy's id.
   */
  const duplicate = async (id: string): Promise<string | null> => {
    if (!s?.byId.has(id)) return null;
    const tasks = s.data.tasks;
    const kids = (pid: string) => tasks.filter((t) => t.parentId === pid);
    const copyOf = new Map<string, string>();
    const copy = async (t: Task, place: { parentId: string | null; sort: string }) => {
      const made = await m.create.mutateAsync({
        ...place,
        name: t.name,
        kind: t.kind,
        mode: t.mode,
        durationMin: t.durationMin,
        pinnedStart: t.pinnedStart,
        assigneeIds: [...t.assigneeIds],
        tagIds: [...t.tagIds],
        notes: t.notes,
        checklist: t.checklist.map((c) => ({ text: c.text, done: false })),
        repeat: t.repeat,
        repeatUntil: t.repeatUntil,
        skipDates: [...t.skipDates],
        anytime: t.anytime,
        optional: t.optional,
        skipped: t.skipped,
        planAmount: t.planAmount ?? null,
        planUnit: t.planUnit ?? "",
        trackerId: t.trackerId ?? null,
      });
      copyOf.set(t.id, made.id);
      for (const k of kids(t.id)) await copy(k, { parentId: made.id, sort: k.sort });
    };
    const root = s.byId.get(id) as Task;
    await copy(root, sortAfter(tasks, id));
    for (const d of s.data.deps) {
      const succ = copyOf.get(d.succId);
      if (!succ) continue;
      // Links inside the copied tree point at the copies; links from outside stay.
      m.createDep.mutate({ predId: copyOf.get(d.predId) ?? d.predId, succId: succ, type: d.type, lagMin: d.lagMin });
    }
    return copyOf.get(id) ?? null;
  };

  /** Deletes a task (asking first when it has subtasks) and selects a neighbour. */
  /**
   * Deletes tasks (with their subtasks). When other tasks wait for them, what
   * happens to those follows Settings › Editing, asked the first time:
   * reconnect them to what the deleted ones
   * waited for, keep their times (fixed starts), or just delete. `how` forces one
   * (the right-click menu's explicit choices).
   */
  const removeTasks = async (ids: string[], how?: "reconnect" | "keep" | "plain") => {
    if (!s || !ids.length) return;
    const gone = new Set<string>();
    const add = (id: string) => {
      gone.add(id);
      for (const t of s.data.tasks) if (t.parentId === id && !gone.has(t.id)) add(t.id);
    };
    for (const id of ids) add(id);
    const kids = gone.size - ids.length;
    const sure = (m: string) => confirmBox(m, { ok: "Delete", danger: true });
    if (ids.length === 1 && kids) {
      if (!(await sure(`Delete “${s.byId.get(ids[0] as string)?.name}” and its ${kids} subtask(s)?`))) return;
    } else if (ids.length > 1 && !(await sure(`Delete ${ids.length} tasks${kids ? " (and their subtasks)" : ""}?`)))
      return;

    const after = s.data.deps.filter((d) => gone.has(d.predId) && !gone.has(d.succId));
    let mode: "reconnect" | "keep" | "plain" = "plain";
    // Done without asking because of a remembered choice: the message says how to change it.
    let fromSetting = false;
    if (after.length) {
      const saved = useUi.getState().deleteLinked;
      if (how) mode = how;
      else if (saved !== "ask") {
        mode = saved;
        fromSetting = true;
      } else {
        const names = [...new Set(after.map((d) => s.byId.get(d.succId)?.name ?? "?"))];
        const a = await askChoice({
          title: `${names.length} task(s) wait for ${ids.length === 1 ? `“${s.byId.get(ids[0] as string)?.name}”` : "these"}`,
          text: `What should happen to ${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""}?`,
          options: [
            {
              id: "reconnect",
              label: "Reconnect them",
              hint: "They wait for what it waited for instead (A → B → C becomes A → C).",
            },
            { id: "keep", label: "Keep their times", hint: "They stay where they are now: their starts become fixed." },
            { id: "plain", label: "Just delete", hint: "Its links go; they move to what's left (MS Project's way)." },
          ],
          settingsHint:
            "Delete (the key, and Delete in the menus) will then do this without asking. Change it in Settings › Editing.",
        });
        if (!a) return;
        mode = a.id;
        if (a.remember) useUi.getState().set({ deleteLinked: a.id });
      }
    }

    const rows = s.rows;
    const last = rows.findIndex((r) => r.task.id === ids[ids.length - 1]);
    const next =
      rows.slice(last + 1).find((r) => !gone.has(r.task.id)) ?? [...rows].reverse().find((r) => !gone.has(r.task.id));
    useUi.getState().select(next?.task.id ?? null);
    for (const id of ids) m.remove.mutate(id);

    const change = fromSetting ? " · Settings › Editing to change" : "";
    if (mode === "plain" && fromSetting)
      toast(`Deleted; ${new Set(after.map((d) => d.succId)).size} task(s) lost a link${change}.`);
    const pinNow = (id: string) => {
      const start = s.result?.times.get(id)?.start;
      if (start != null) m.update.mutate({ id, patch: { mode: "manual", pinnedStart: start } });
    };
    if (mode === "reconnect") {
      const r = linksAfterDelete(s.data.deps, gone);
      for (const l of r.create) m.createDep.mutate(l);
      for (const id of r.orphans) pinNow(id);
      if (r.create.length || r.orphans.length)
        toast(
          `${[
            r.create.length && `Reconnected ${r.create.length} link(s)`,
            r.orphans.length && `${r.orphans.length} task(s) kept their times`,
          ]
            .filter(Boolean)
            .join("; ")}${change}.`,
        );
    } else if (mode === "keep") {
      const succs = [...new Set(after.map((d) => d.succId))];
      for (const id of succs) pinNow(id);
      toast(`${succs.length} task(s) kept their times (fixed starts)${change}.`);
    }
  };

  const remove = (id: string) => {
    if (!s) return;
    if (dayOf(s, id)) {
      useUi.getState().select(null);
      return void days.remove(id, () => {});
    }
    void removeTasks([id]);
  };

  return {
    data,
    isLoading,
    error,
    s,
    people,
    tags,
    peopleMap,
    tagMap,
    derived,
    m,
    logs,
    update,
    link,
    setPreds,
    reparent,
    reparentMany,
    duplicate,
    remove,
    removeTasks,
    /** Stores a computed routine day (if needed) and gives its stored id. */
    ensure: days.ensure,
  };
}
export type ProjectView = ReturnType<typeof useProjectView>;
