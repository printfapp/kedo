// Pure helpers for ordering and re-parenting tasks (fractional sort keys).
import type { Task } from "@kedo/core";
import { generateKeyBetween } from "fractional-indexing";

type T = Pick<Task, "id" | "parentId" | "sort">;

export function siblings<X extends T>(tasks: readonly X[], parentId: string | null): X[] {
  return tasks
    .filter((t) => (t.parentId ?? null) === parentId)
    .sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : a.id < b.id ? -1 : 1));
}

function between(a: string | null, b: string | null): string {
  try {
    return generateKeyBetween(a, b);
  } catch {
    // Keys not made by fractional-indexing (hand-written YAML, old data): sort after `a`.
    return `${a ?? ""}V`;
  }
}

/** Sort key for a new last child of `parentId`. */
export function sortAtEnd(tasks: readonly T[], parentId: string | null): string {
  const sib = siblings(tasks, parentId);
  return between(sib.at(-1)?.sort ?? null, null);
}

/** Sort key right after `afterId` among its siblings. */
export function sortAfter(tasks: readonly T[], afterId: string): { parentId: string | null; sort: string } {
  const after = tasks.find((t) => t.id === afterId);
  if (!after) return { parentId: null, sort: sortAtEnd(tasks, null) };
  const sib = siblings(tasks, after.parentId ?? null);
  const i = sib.findIndex((t) => t.id === afterId);
  return { parentId: after.parentId ?? null, sort: between(after.sort, sib[i + 1]?.sort ?? null) };
}

/** Indent: become the last child of the previous sibling. Null when there is none. */
export function indentPatch(tasks: readonly T[], id: string): { parentId: string; sort: string } | null {
  const t = tasks.find((x) => x.id === id);
  if (!t) return null;
  const sib = siblings(tasks, t.parentId ?? null);
  const prev = sib[sib.findIndex((x) => x.id === id) - 1];
  if (!prev) return null;
  return { parentId: prev.id, sort: sortAtEnd(tasks, prev.id) };
}

/** Outdent: become the sibling right after the current parent. Null at top level. */
export function outdentPatch(tasks: readonly T[], id: string): { parentId: string | null; sort: string } | null {
  const t = tasks.find((x) => x.id === id);
  if (!t?.parentId) return null;
  return sortAfter(
    tasks.filter((x) => x.id !== id),
    t.parentId,
  );
}

/**
 * Indent or outdent several tasks together, as one block. `ids` in row order.
 * A task whose parent is also picked moves with it. Indent goes top to bottom
 * (consecutive siblings all go under the row above the first); outdent goes
 * bottom to top, so they keep their order after the parent.
 */
export function reparentManyPatches(
  tasks: readonly T[],
  ids: readonly string[],
  dir: "in" | "out",
): { id: string; patch: { parentId: string | null; sort: string } }[] {
  const picked = new Set(ids);
  const parentOf = (id: string | null | undefined) => tasks.find((t) => t.id === id)?.parentId ?? null;
  const roots = ids.filter((id) => {
    for (let p = parentOf(id); p; p = parentOf(p)) if (picked.has(p)) return false;
    return tasks.some((t) => t.id === id);
  });
  let work = [...tasks];
  const out: { id: string; patch: { parentId: string | null; sort: string } }[] = [];
  for (const id of dir === "in" ? roots : [...roots].reverse()) {
    const patch = dir === "in" ? indentPatch(work, id) : outdentPatch(work, id);
    if (!patch) continue;
    work = work.map((t) => (t.id === id ? { ...t, ...patch } : t));
    out.push({ id, patch });
  }
  return out;
}

/**
 * Drag-and-drop: put `id` just before `beforeId` (at that row's level), or at the
 * end of the top level when `beforeId` is null. Null when it would not move or
 * would go inside its own subtree.
 */
export function moveBeforePatch(
  tasks: readonly T[],
  id: string,
  beforeId: string | null,
): { parentId: string | null; sort: string } | null {
  if (beforeId === id) return null;
  const rest = tasks.filter((t) => t.id !== id);
  if (beforeId == null) return { parentId: null, sort: sortAtEnd(rest, null) };
  const before = tasks.find((t) => t.id === beforeId);
  if (!before) return null;
  // Not into its own subtree.
  for (let p = before.parentId; p; p = tasks.find((t) => t.id === p)?.parentId ?? null) if (p === id) return null;
  const parentId = before.parentId ?? null;
  const sib = siblings(rest, parentId);
  const i = sib.findIndex((t) => t.id === beforeId);
  const me = tasks.find((t) => t.id === id);
  // Already right there.
  if (me && (me.parentId ?? null) === parentId) {
    const all = siblings(tasks, parentId);
    const j = all.findIndex((t) => t.id === id);
    if (all[j + 1]?.id === beforeId) return null;
  }
  return { parentId, sort: between(sib[i - 1]?.sort ?? null, before.sort) };
}

/** Move up/down among siblings. Null at the edge. */
export function movePatch(tasks: readonly T[], id: string, dir: -1 | 1): { sort: string } | null {
  const t = tasks.find((x) => x.id === id);
  if (!t) return null;
  const sib = siblings(tasks, t.parentId ?? null);
  const i = sib.findIndex((x) => x.id === id);
  if (dir === -1) {
    const before = sib[i - 1];
    return before ? { sort: between(sib[i - 2]?.sort ?? null, before.sort) } : null;
  }
  const after = sib[i + 1];
  return after ? { sort: between(after.sort, sib[i + 2]?.sort ?? null) } : null;
}

export const PALETTE = ["#3B6FD8", "#C25E14", "#2E8A57", "#8B5CF6", "#D0342C", "#0E8C9A", "#B7791F", "#6B7280"];
/** A colour for the n-th person. */
export const personColor = (n: number) => PALETTE[n % PALETTE.length] as string;
