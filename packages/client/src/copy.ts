// Moving a workspace: a .kedo file → a server, a server →
// a file, a file → another. Everything is copied into the other workspace, next to what's there:
// a person, tag or tracker with the same name is joined with it ("Me" with
// "Me"), not doubled; a project whose name is taken gets " (2)". Every copied
// record gets a new id, so copying twice gives two copies, never a clash. What
// belongs to the cloud workspace (shared calendar links, the account a person
// is) stays behind. The original isn't changed: a copy, not a sync.
//
// It's driven by the workspace schema: every relation field is pointed at the
// new ids, whichever collection it's in, so a new field is copied too.
import { type CollectionName, type Id, schema } from "@kedo/core";
import type { WorkspaceDoc } from "./file";
import { type KedoStore, newId } from "./index";

type Row = { id: string } & Record<string, unknown>;
type Rows = Record<CollectionName, Row[]>;

/** What a store has, for copying: every record of every collection (archived projects too). */
export type WorkspaceRecords = Omit<WorkspaceDoc, "kedo" | "version">;

export interface CopyPlan {
  /** The records to add, in an order where each one's references come first. */
  add: WorkspaceRecords;
  /** How many were joined with one already there. */
  joined: { people: number; tags: number; trackers: number };
}

export interface CopySummary {
  projects: number;
  people: number;
  tags: number;
  trackers: number;
  tasks: number;
  entries: number;
  joined: CopyPlan["joined"];
}

const key = (name: unknown) =>
  String(name ?? "")
    .trim()
    .toLowerCase();

/** Fields that belong to the workspace they're in, not to what's copied. */
const LEFT_BEHIND: Partial<Record<CollectionName, Record<string, unknown>>> = {
  projects: { icsToken: null, icsCreatedAt: null, icsExpiresAt: null, icsLastUsedAt: null },
  people: { userId: null },
};

/** Counts what a workspace has (the move dialogs show it). */
export function countRecords(r: WorkspaceRecords) {
  return {
    projects: r.projects.length,
    people: r.people.length,
    tags: r.tags.length,
    trackers: r.trackers.length,
    tasks: r.tasks.filter((t) => !t.occurrenceOf).length,
    entries: r.entries.length,
  };
}

/**
 * What to add to a workspace that has `there` (its people, tags, trackers and
 * project names) to copy `from` into it. Pure: no store is touched.
 */
export function planCopy(
  from: WorkspaceRecords,
  there: Pick<WorkspaceRecords, "people" | "tags" | "trackers" | "projects">,
  makeId: () => Id = newId,
): CopyPlan {
  const src = from as unknown as Rows;
  const ids = Object.fromEntries(schema.COLLECTIONS.map((c) => [c.name, new Map<Id, Id>()])) as Record<
    CollectionName,
    Map<Id, Id>
  >;
  const joined = { people: 0, tags: 0, trackers: 0 };

  // People, tags, trackers: the one with the same name ("Me" is whoever is "Me" there).
  const self = there.people.find((p) => p.isSelf);
  for (const c of ["people", "tags", "trackers"] as const) {
    const byName = new Map((there[c] as unknown as Row[]).map((r) => [key(r.name), r.id]));
    for (const r of src[c]) {
      const same = c === "people" && r.isSelf && self ? self.id : byName.get(key(r.name));
      if (same) {
        ids[c].set(r.id, same);
        joined[c]++;
      } else {
        ids[c].set(r.id, makeId());
        byName.set(key(r.name), ids[c].get(r.id) as Id); // two of a name here: one there
      }
    }
  }
  for (const c of ["projects", "tasks", "dependencies", "entries"] as const)
    for (const r of src[c]) ids[c].set(r.id, makeId());

  // Each record to add: a new id, its references pointed at the new ids (or cleared: not copied).
  const taken = new Set(there.projects.map((p) => key(p.name)));
  const add = Object.fromEntries(schema.COLLECTIONS.map((c) => [c.name, [] as Row[]])) as Rows;
  for (const c of schema.COLLECTIONS) {
    const added = new Set<Id>();
    for (const r of src[c.name]) {
      const id = ids[c.name].get(r.id) as Id;
      if (added.has(id) || (c.name !== "projects" && isThere(there, c.name, id))) continue; // joined
      added.add(id);
      const out: Row = { ...r, ...LEFT_BEHIND[c.name], id };
      for (const [k, f] of Object.entries(c.fields as Record<string, schema.Field>)) {
        if (f.kind !== "relation" || f.to === "users") continue;
        const map = ids[f.to];
        const v = r[k];
        out[k] = f.many
          ? [...new Set(((v as Id[] | null) ?? []).map((x) => map.get(x)).filter((x): x is Id => !!x))]
          : typeof v === "string" && v
            ? (map.get(v) ?? null)
            : null;
      }
      if (c.name === "projects") {
        let name = String(r.name);
        for (let n = 2; taken.has(key(name)); n++) name = `${r.name} (${n})`;
        taken.add(key(name));
        out.name = name;
      }
      add[c.name].push(out);
    }
  }
  add.tasks = parentsFirst(add.tasks);
  // A record whose required reference wasn't copied (a link to a task that isn't there) is left out.
  add.dependencies = add.dependencies.filter((d) => d.projectId && d.predId && d.succId);
  add.tasks = add.tasks.filter((t) => t.projectId);
  return { add: add as unknown as WorkspaceRecords, joined };
}

function isThere(there: Pick<WorkspaceRecords, "people" | "tags" | "trackers">, c: CollectionName, id: Id): boolean {
  if (c !== "people" && c !== "tags" && c !== "trackers") return false;
  return (there[c] as unknown as Row[]).some((r) => r.id === id);
}

/** Tasks ordered so a subtask comes after its parent, and a routine's day after the routine. */
function parentsFirst(tasks: Row[]): Row[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const out: Row[] = [];
  const done = new Set<Id>();
  const visit = (t: Row, path: Set<Id>) => {
    if (done.has(t.id) || path.has(t.id)) return;
    path.add(t.id);
    for (const k of ["parentId", "occurrenceOf"]) {
      const up = byId.get(t[k] as Id);
      if (up) visit(up, path);
    }
    done.add(t.id);
    out.push(t);
  };
  for (const t of tasks) visit(t, new Set());
  return out;
}

/**
 * Copies everything in `from` into `to` (see the top of this file). The
 * original isn't changed. All or nothing: if adding fails part way, what was
 * added is taken away again.
 */
export async function copyWorkspace(from: KedoStore, to: KedoStore): Promise<CopySummary> {
  const [records, people, tags, trackers, projects] = await Promise.all([
    from.readAll(),
    to.listPeople(),
    to.listTags(),
    to.listTrackers(),
    to.readAll().then((r) => r.projects),
  ]);
  const plan = planCopy(records, { people, tags, trackers, projects });
  await to.addAll(plan.add);
  return { ...countRecords(plan.add), joined: plan.joined };
}
