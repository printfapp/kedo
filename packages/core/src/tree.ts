// Task hierarchy helpers: children lookup, ordering, WBS numbers.
import type { Id, Task } from "./types";

type TreeTask = Pick<Task, "id" | "parentId" | "sort">;

export interface Tree<T extends TreeTask = TreeTask> {
  byId: Map<Id, T>;
  /** Children per parent id, ordered by `sort`. Key `null` holds the roots. */
  children: Map<Id | null, T[]>;
}

const bySort = (a: TreeTask, b: TreeTask) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : a.id < b.id ? -1 : 1);

export function buildTree<T extends TreeTask>(tasks: readonly T[]): Tree<T> {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const children = new Map<Id | null, T[]>();
  for (const t of tasks) {
    // A parent that isn't in the set (deleted, other project) makes the task a root.
    const parent = t.parentId && byId.has(t.parentId) ? t.parentId : null;
    const list = children.get(parent);
    if (list) list.push(t);
    else children.set(parent, [t]);
  }
  for (const list of children.values()) list.sort(bySort);
  return { byId, children };
}

export function isSummary(tree: Tree, id: Id): boolean {
  return (tree.children.get(id)?.length ?? 0) > 0;
}

/** Depth-first order (parent before its children, siblings by sort) — the grid's row order. */
export function flatten<T extends TreeTask>(tree: Tree<T>): T[] {
  const out: T[] = [];
  const visit = (parent: Id | null) => {
    for (const t of tree.children.get(parent) ?? []) {
      out.push(t);
      visit(t.id);
    }
  };
  visit(null);
  return out;
}

/** WBS numbers: "1", "1.2", "1.2.3" by position among siblings. */
export function wbsNumbers(tree: Tree): Map<Id, string> {
  const out = new Map<Id, string>();
  const visit = (parent: Id | null, prefix: string) => {
    (tree.children.get(parent) ?? []).forEach((t, i) => {
      const n = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
      out.set(t.id, n);
      visit(t.id, n);
    });
  };
  visit(null, "");
  return out;
}

/** All descendants of `id` (not including it). */
export function descendants(tree: Tree, id: Id): Id[] {
  const out: Id[] = [];
  const stack = [...(tree.children.get(id) ?? [])];
  while (stack.length) {
    const t = stack.pop() as TreeTask;
    out.push(t.id);
    stack.push(...(tree.children.get(t.id) ?? []));
  }
  return out;
}

/** Ancestors of `id`, nearest first. */
export function ancestors(tree: Tree, id: Id): Id[] {
  const out: Id[] = [];
  let cur = tree.byId.get(id)?.parentId ?? null;
  while (cur && tree.byId.has(cur) && !out.includes(cur)) {
    out.push(cur);
    cur = tree.byId.get(cur)?.parentId ?? null;
  }
  return out;
}
