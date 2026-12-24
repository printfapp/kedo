// Rewiring links when tasks are deleted or inserted: inserting into a chain,
// deleting a linked task.
import type { Dependency, DepType, Id } from "./types";

export type LinkSpec = { predId: Id; succId: Id; type: DepType; lagMin: number };

/**
 * Deleting `deleted` (A → B → C, delete B): the links that reconnect what came
 * after to what the deleted tasks waited for (A → C, lags added, the type of the
 * link into C), through chains of deleted tasks too (A → B → C → D, delete B and
 * C: A → D). `orphans`: tasks that waited for a deleted one and now wait for
 * nothing; they keep their times by getting a fixed start.
 */
export function linksAfterDelete(
  deps: readonly Pick<Dependency, "predId" | "succId" | "type" | "lagMin">[],
  deleted: ReadonlySet<Id>,
): { create: LinkSpec[]; orphans: Id[] } {
  // Walk back from each deleted task to the surviving tasks it waited for.
  const into = (id: Id) => deps.filter((d) => d.succId === id);
  const roots = (id: Id, lag: number, seen: Set<Id>): { predId: Id; lag: number }[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    return into(id).flatMap((d) =>
      deleted.has(d.predId) ? roots(d.predId, lag + d.lagMin, seen) : [{ predId: d.predId, lag: lag + d.lagMin }],
    );
  };
  const create: LinkSpec[] = [];
  const orphans: Id[] = [];
  const exists = (p: Id, s: Id) =>
    deps.some((d) => d.predId === p && d.succId === s) || create.some((c) => c.predId === p && c.succId === s);
  // Surviving tasks that wait for a deleted one.
  const after = deps.filter((d) => deleted.has(d.predId) && !deleted.has(d.succId));
  const succs = [...new Set(after.map((d) => d.succId))];
  for (const succId of succs) {
    const links = after.filter((d) => d.succId === succId);
    const keeps = deps.some((d) => d.succId === succId && !deleted.has(d.predId));
    let found = false;
    for (const l of links)
      for (const r of roots(l.predId, l.lagMin, new Set())) {
        if (r.predId === succId) continue;
        found = true;
        if (!exists(r.predId, succId)) create.push({ predId: r.predId, succId, type: l.type, lagMin: r.lag });
      }
    if (!found && !keeps) orphans.push(succId);
  }
  return { create, orphans };
}

/**
 * Inserting `task` into the link pred → succ: pred → task (FS, no lag) and
 * task → succ with the old link's type and lag (a lag is usually a wait before
 * the next step, so it stays in front of it).
 */
export function insertIntoLink(link: Pick<Dependency, "predId" | "succId" | "type" | "lagMin">, task: Id): LinkSpec[] {
  return [
    { predId: link.predId, succId: task, type: "FS", lagMin: 0 },
    { predId: task, succId: link.succId, type: link.type, lagMin: link.lagMin },
  ];
}
