// Project ⇄ PlanDoc: export a project as a plan, and work out what an import
// would change (create / update / delete) so it can be previewed and applied.
import { type PlanDep, type PlanDoc, type PlanTask, slugify, uniqueKey } from "./plan";
import { partition } from "./routines";
import {
  assigneesOf,
  type Dependency,
  type DepType,
  type Id,
  type Person,
  type Project,
  type Tag,
  type Task,
} from "./types";

export interface Snapshot {
  project: Pick<Project, "name" | "startAt" | "timezone">;
  tasks: readonly Task[];
  deps: readonly Dependency[];
  people: readonly Person[];
  tags: readonly Tag[];
}

/** Tasks in grid order: depth-first, siblings by sort. */
export function treeOrder(tasks: readonly Task[]): Task[] {
  const kids = new Map<Id | null, Task[]>();
  const ids = new Set(tasks.map((t) => t.id));
  for (const t of tasks) {
    const p = t.parentId && ids.has(t.parentId) ? t.parentId : null;
    kids.set(p, [...(kids.get(p) ?? []), t]);
  }
  for (const list of kids.values()) list.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
  const out: Task[] = [];
  const walk = (p: Id | null) => {
    for (const t of kids.get(p) ?? []) {
      out.push(t);
      walk(t.id);
    }
  };
  walk(null);
  return out;
}

/**
 * The project as a plan. Tasks without a key get one from their name;
 * `newKeys` lists them so the caller can save them (later imports then match).
 */
/** Stored routine days are history, not part of the text format (routines v2). */
export function withoutOccurrences(tasks: readonly Task[]): Task[] {
  const stored = new Set([...partition(tasks).stored.values()].flatMap((m) => [...m.values()].flat().map((t) => t.id)));
  return tasks.filter((t) => !stored.has(t.id));
}

export function projectToPlan(s: Snapshot): { doc: PlanDoc; newKeys: Map<Id, string> } {
  const ordered = treeOrder(withoutOccurrences(s.tasks));
  const taken = new Set(ordered.flatMap((t) => (t.key ? [t.key] : [])));
  const keyOf = new Map<Id, string>();
  const newKeys = new Map<Id, string>();
  for (const t of ordered) {
    if (t.key) keyOf.set(t.id, t.key);
    else {
      const k = uniqueKey(slugify(t.name), taken);
      keyOf.set(t.id, k);
      newKeys.set(t.id, k);
    }
  }
  const person = new Map(s.people.map((p) => [p.id, p.name]));
  const tag = new Map(s.tags.map((t) => [t.id, t.name]));
  const tasks: PlanTask[] = ordered.map((t) => ({
    key: keyOf.get(t.id) ?? "",
    parentKey: t.parentId ? (keyOf.get(t.parentId) ?? null) : null,
    name: t.name,
    kind: t.kind,
    mode: t.mode,
    durationMin: t.durationMin,
    pinnedStart: t.pinnedStart,
    assignees: assigneesOf(t).flatMap((id) => person.get(id) ?? []),
    tags: t.tagIds.flatMap((id) => tag.get(id) ?? []),
    notes: t.notes,
    doneAt: t.doneAt,
    repeat: t.repeat,
    repeatUntil: t.repeatUntil,
    skipDates: [...t.skipDates],
    checklist: t.checklist.map((c) => ({ ...c })),
    anytime: t.anytime,
    optional: t.optional,
    skipped: t.skipped,
  }));
  const deps: PlanDep[] = s.deps.flatMap((d) => {
    const pred = keyOf.get(d.predId);
    const succ = keyOf.get(d.succId);
    return pred && succ ? [{ pred, succ, type: d.type, lagMin: d.lagMin }] : [];
  });
  const used = <T>(xs: (T | null)[]) => [...new Set(xs.filter((x): x is T => x != null))];
  return {
    doc: {
      project: { ...s.project },
      people: used(tasks.flatMap((t) => t.assignees)),
      tags: used(tasks.flatMap((t) => t.tags)),
      tasks,
      deps,
    },
    newKeys,
  };
}

// ---------- import diff ----------

export type ImportTask = PlanTask & { sort: string };

export interface ImportDiff {
  project: { name: string; startAt: number | null; timezone: string; changes: string[] };
  /** Names not found among the account's people / tags (matched case-insensitively). */
  newPeople: string[];
  newTags: string[];
  /** Parents before children. */
  create: ImportTask[];
  update: { id: Id; task: ImportTask; changes: string[] }[];
  /** Tasks in the project but not in the file (children listed before parents). */
  remove: { id: Id; name: string }[];
  /** Plan key → existing task id, for every matched task (changed or not). */
  matched: Record<string, Id>;
  depsAdd: PlanDep[];
  depsUpdate: { id: Id; type: DepType; lagMin: number }[];
  /** Links between tasks that stay, missing from the file. */
  depsRemove: Id[];
  /** Nothing would change. */
  empty: boolean;
}

const lc = (s: string) => s.trim().toLowerCase();

/**
 * What importing `doc` into the project would change. Tasks match by key;
 * tasks never exported (no key) match by name and parent. `sortKeys(n)` makes n
 * ordered sort keys (fractional indexing lives in the client).
 */
export function diffPlan(doc: PlanDoc, snap: Snapshot, sortKeys: (n: number) => string[]): ImportDiff {
  const s = { ...snap, tasks: withoutOccurrences(snap.tasks) };
  const people = new Map(s.people.map((p) => [lc(p.name), p]));
  const tags = new Map(s.tags.map((t) => [lc(t.name), t]));
  const newPeople = doc.people.filter((n) => !people.has(lc(n)));
  const newTags = doc.tags.filter((n) => !tags.has(lc(n)));

  // Match tasks.
  const byKey = new Map(s.tasks.flatMap((t) => (t.key ? [[t.key, t] as const] : [])));
  const used = new Set<Id>();
  const matched: Record<string, Id> = {};
  for (const t of doc.tasks) {
    const hit = byKey.get(t.key);
    if (hit) {
      matched[t.key] = hit.id;
      used.add(hit.id);
    }
  }
  for (const t of doc.tasks) {
    if (matched[t.key]) continue;
    const parentId = t.parentKey ? (matched[t.parentKey] ?? null) : null;
    const hit = s.tasks.find(
      (x) => !x.key && !used.has(x.id) && lc(x.name) === lc(t.name) && (x.parentId ?? null) === parentId,
    );
    if (hit) {
      matched[t.key] = hit.id;
      used.add(hit.id);
    }
  }

  // Sort keys: siblings in document order. A group whose tasks all exist under
  // the same parent, already in this order, keeps its keys.
  const groups = new Map<string | null, PlanTask[]>();
  for (const t of doc.tasks) groups.set(t.parentKey, [...(groups.get(t.parentKey) ?? []), t]);
  const sortOf = new Map<string, string>();
  const byId = new Map(s.tasks.map((t) => [t.id, t]));
  for (const [parentKey, list] of groups) {
    const parentId = parentKey ? (matched[parentKey] ?? "new") : null;
    const cur = list.map((t) => byId.get(matched[t.key] ?? ""));
    const keep =
      cur.every((c) => c && (c.parentId ?? null) === parentId) &&
      cur.every((c, i) => i === 0 || (cur[i - 1]?.sort ?? "") < (c?.sort ?? ""));
    const keys = keep ? cur.map((c) => c?.sort ?? "") : sortKeys(list.length);
    list.forEach((t, i) => {
      sortOf.set(t.key, keys[i] ?? "");
    });
  }

  const personName = new Map(s.people.map((p) => [p.id, p.name]));
  const tagName = new Map(s.tags.map((t) => [t.id, t.name]));
  const create: ImportTask[] = [];
  const update: ImportDiff["update"] = [];
  const keyOfId = new Map(Object.entries(matched).map(([k, id]) => [id, k]));
  for (const t of doc.tasks) {
    const task = { ...t, sort: sortOf.get(t.key) ?? "" };
    const id = matched[t.key];
    const cur = id ? s.tasks.find((x) => x.id === id) : undefined;
    if (!cur) {
      create.push(task);
      continue;
    }
    const changes: string[] = [];
    if (cur.name !== t.name) changes.push(`name “${cur.name}” → “${t.name}”`);
    if (cur.kind !== t.kind) changes.push(t.kind === "milestone" ? "now a milestone" : "no longer a milestone");
    if (cur.mode !== t.mode || cur.pinnedStart !== t.pinnedStart) changes.push("start");
    if (cur.durationMin !== t.durationMin) changes.push("duration");
    const curWho = assigneesOf(cur).map((id) => personName.get(id) ?? "");
    if (curWho.map(lc).join("|") !== t.assignees.map(lc).join("|"))
      changes.push(`who → ${t.assignees.join(", ") || "nobody"}`);
    const curTags = cur.tagIds.map((x) => lc(tagName.get(x) ?? "")).sort();
    if (curTags.join("|") !== t.tags.map(lc).sort().join("|")) changes.push("tags");
    if (cur.notes !== t.notes) changes.push("notes");
    if (cur.doneAt !== t.doneAt) changes.push(t.doneAt == null ? "not done" : "done");
    if ((cur.repeat ?? null) !== (t.repeat ?? null))
      changes.push(t.repeat ? `repeats ${t.repeat}` : "no longer repeats");
    if (JSON.stringify(cur.checklist) !== JSON.stringify(t.checklist)) changes.push("checklist");
    if (cur.anytime !== t.anytime) changes.push(t.anytime ? "anytime" : "no longer anytime");
    if (cur.optional !== t.optional || cur.skipped !== t.skipped)
      changes.push(t.skipped ? "skipped" : t.optional ? "optional" : "no longer optional");
    const curParentKey = cur.parentId ? (keyOfId.get(cur.parentId) ?? "?") : null;
    if (curParentKey !== t.parentKey) changes.push("moved");
    else if (cur.sort !== task.sort) changes.push("order");
    if (cur.key !== t.key) changes.push("id");
    if (changes.length) update.push({ id: cur.id, task, changes });
  }

  // Not in the file: delete, deepest first.
  const depth = (t: Task): number => {
    let d = 0;
    for (let p = t.parentId; p; p = s.tasks.find((x) => x.id === p)?.parentId ?? null) d++;
    return d;
  };
  const remove = s.tasks
    .filter((t) => !used.has(t.id))
    .sort((a, b) => depth(b) - depth(a))
    .map((t) => ({ id: t.id, name: t.name }));

  // Links, matched by (pred, succ) keys.
  const depKey = (pred: string, succ: string) => `${pred}>${succ}`;
  const want = new Map(doc.deps.map((d) => [depKey(d.pred, d.succ), d]));
  const depsAdd: PlanDep[] = [];
  const depsUpdate: ImportDiff["depsUpdate"] = [];
  const depsRemove: Id[] = [];
  const have = new Set<string>();
  for (const d of s.deps) {
    const pk = keyOfId.get(d.predId);
    const sk = keyOfId.get(d.succId);
    // Links touching a task that is not in the file go (or stay) with that task.
    if (!pk || !sk) continue;
    const w = want.get(depKey(pk, sk));
    if (!w) {
      depsRemove.push(d.id);
      continue;
    }
    have.add(depKey(w.pred, w.succ));
    if (w.type !== d.type || w.lagMin !== d.lagMin) depsUpdate.push({ id: d.id, type: w.type, lagMin: w.lagMin });
  }
  for (const [k, d] of want) if (!have.has(k)) depsAdd.push(d);

  const changes: string[] = [];
  if (doc.project.name !== s.project.name) changes.push(`name “${s.project.name}” → “${doc.project.name}”`);
  if (doc.project.startAt !== s.project.startAt) changes.push("start");
  if (doc.project.timezone !== s.project.timezone) changes.push(`time zone → ${doc.project.timezone}`);

  return {
    project: { ...doc.project, changes },
    newPeople,
    newTags,
    create,
    update,
    remove,
    matched,
    depsAdd,
    depsUpdate,
    depsRemove,
    empty:
      !changes.length &&
      !newPeople.length &&
      !newTags.length &&
      !create.length &&
      !update.length &&
      !remove.length &&
      !depsAdd.length &&
      !depsUpdate.length &&
      !depsRemove.length,
  };
}
