// A workspace kept in a .kedo file: the same KedoStore as a server's,
// over the workspace held in memory, written out after every change through
// `Persist` (the Node and desktop adapters write a temporary file and rename
// it over the old one).
//
// Its rules aren't written here: they come from the workspace schema
// (@kedo/core `schema`), as a server's collections do: defaults and how a
// change is stored (applyPatch), required fields and choices, unique fields,
// references that must exist, and what deleting takes along (cascade) or only
// clears. What's here is each method's own query (orders, filters) and steps.
// Every method changes all or nothing.
import {
  type CollectionName,
  type Dependency,
  type Entry,
  type EpochMin,
  type Id,
  type ImportDiff,
  type Person,
  type Project,
  type StoredTask,
  schema,
  type Tag,
  type Task,
  type TimeLog,
  type Tracker,
} from "@kedo/core";
import type { WorkspaceRecords } from "./copy";
import { ME } from "./defaults";
import { KedoError } from "./errors";
import {
  type ChangeEvent,
  type DepPatch,
  type EntryPatch,
  entryToLog,
  importTaskPatch,
  type KedoStore,
  type LogPatch,
  logToEntryPatch,
  newId,
  type ProjectData,
  type RunningLog,
  storedTaskPatch,
  type TaskPatch,
  type TrackerPatch,
  taskAsPatch,
  timeTracker,
  withLead,
} from "./index";

/** What a .kedo file holds: the version, then every collection of the schema. */
export type WorkspaceDoc = {
  kedo: "workspace";
  version: number;
  projects: Project[];
  people: Person[];
  tags: Tag[];
  trackers: Tracker[];
  tasks: StoredTask[];
  dependencies: Dependency[];
  entries: Entry[];
};

/**
 * Where a file's workspace is kept. The
 * adapter remembers which version of the file it last read or wrote.
 */
export interface Persist {
  /**
   * Writes the file's new text. Throws WorkspaceConflict (with the file's text
   * now) when someone else changed the file since this adapter last read or
   * wrote it; any other error when it can't write (the changes stay in memory).
   */
  write(text: string): Promise<void>;
  /** The file's text if someone else changed it since then; else null. */
  changed?(): Promise<string | null>;
}

/** The file changed under us (the kedo command, the app, a sync service): here it is now. */
export class WorkspaceConflict extends Error {
  constructor(readonly text: string) {
    super("The file was changed elsewhere.");
    this.name = "WorkspaceConflict";
  }
}

/** A change, kept until it's written: it can be run again on a newer copy of the file. */
interface Step {
  fn: () => { result: unknown; events?: Event[] };
  out?: { result: unknown; events?: Event[] };
  /** Why it no longer applies to the newer copy (the caller is told). */
  failed?: unknown;
}

type Row = { id: string } & Record<string, unknown>;
type Def = schema.CollectionDef<Row>;
type Event = ChangeEvent & { projectId: string | null };

const NO_FEED = "A file has no calendar feed: it has no address a calendar can reach.";
const DEFS = schema.ALL as unknown as readonly Def[];
const ANY_DEFS = schema.ALL as readonly schema.CollectionDef<unknown>[];
const def = (name: CollectionName) => DEFS.find((c) => c.name === name) as Def;
const clone = <T>(x: T): T => structuredClone(x);
const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);

const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const by =
  <T>(...keys: ((x: T) => string | number)[]) =>
  (a: T, b: T) => {
    for (const k of keys) {
      const x = k(a);
      const y = k(b);
      const d = typeof x === "number" && typeof y === "number" ? x - y : text(String(x), String(y));
      if (d) return d;
    }
    return 0;
  };
/** A time log: an entry on a task that is time (a span, or a running timer). */
const isLog = (e: Entry) => !!e.taskId && (e.end != null || e.running);

function emptyDoc(): WorkspaceDoc {
  return {
    kedo: "workspace",
    version: schema.FILE_VERSION,
    projects: [],
    people: [],
    tags: [],
    trackers: [],
    tasks: [],
    dependencies: [],
    entries: [],
  };
}

/** A new workspace: "Me" (no trackers: the ready-made sets are offered, defaults.ts). */
export function newWorkspace(): WorkspaceDoc {
  const doc = emptyDoc();
  doc.people.push(schema.blank(schema.people, newId(), { name: ME.name, color: ME.color, isSelf: true }));
  return doc;
}

/** Reads a .kedo file's text: an older version is brought up to date, a newer one refused. */
export function parseWorkspace(src: string): WorkspaceDoc {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(src);
  } catch {
    throw new KedoError(400, "This isn't a kedo file (it isn't JSON).");
  }
  if (raw?.kedo !== "workspace") throw new KedoError(400, "This isn't a kedo workspace file.");
  if (typeof raw.version !== "number" || raw.version > schema.FILE_VERSION)
    throw new KedoError(400, "This file was made by a newer kedo: update kedo to open it.");
  const up = schema.upgrade(raw as Record<string, unknown> & { version: number });
  const doc = emptyDoc() as unknown as Record<string, Row[]>;
  // Each object as the schema has it: missing fields get their defaults, unknown ones go.
  for (const c of DEFS) {
    const rows = Array.isArray(up[c.name]) ? (up[c.name] as Row[]) : [];
    doc[c.name] = rows.map((r) => schema.blank(c, r.id, r));
  }
  return doc as unknown as WorkspaceDoc;
}

export class FileStore implements KedoStore {
  readonly kind = "file" as const;
  private doc: WorkspaceDoc;
  private readonly persist: Persist | undefined;
  /** Changes and writes, one at a time, in order. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Changes made here and not yet in the file. */
  private unsaved: Step[] = [];
  private readonly checkOnRead: boolean;
  private readonly listeners = new Set<{ projectId: string; cb: (e: ChangeEvent) => void }>();
  private readonly reloadListeners = new Set<() => void>();

  /** `doc`: a parsed file (parseWorkspace) or a new one (newWorkspace). No `persist`: kept in memory only. */
  /**
   * `checkOnRead`: look for changes made elsewhere before every read too (the
   * kedo command's MCP server, which runs for long); the app checks on a timer.
   */
  constructor(doc: WorkspaceDoc = newWorkspace(), persist?: Persist, opts: { checkOnRead?: boolean } = {}) {
    this.doc = doc;
    this.persist = persist;
    this.checkOnRead = !!opts.checkOnRead;
  }

  /** The file's text as it is now. */
  toText(): string {
    return `${JSON.stringify(this.doc, null, 2)}\n`;
  }

  /** Called when the workspace was reloaded with changes made elsewhere (the app refreshes everything). */
  onReload(cb: () => void): () => void {
    this.reloadListeners.add(cb);
    return () => this.reloadListeners.delete(cb);
  }

  /** Takes changes made elsewhere, if there are any (the app calls it on a timer and on focus). */
  refresh(): Promise<void> {
    return this.serial(() => this.pull());
  }

  /** Writes the changes not in the file yet (after a failed write: Try again). */
  save(): Promise<void> {
    return this.serial(() => this.push());
  }

  /** Waits for every change and write so far. */
  async flush(): Promise<void> {
    await this.serial(async () => {});
  }

  // ---- two writers, one file ----

  private serial<T>(f: () => Promise<T>): Promise<T> {
    const run = this.queue.then(f);
    this.queue = run.catch(() => {});
    return run;
  }

  /** Runs a change on the workspace, all or nothing. */
  private apply(step: Step): void {
    // Rows are never changed in place (a change puts a new row in), so copying
    // the lists is enough to undo; much cheaper than copying every row.
    const before = Object.fromEntries(
      Object.entries(this.doc).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]),
    ) as unknown as WorkspaceDoc;
    try {
      step.out = step.fn();
    } catch (e) {
      this.doc = before;
      throw e;
    }
  }

  /**
   * Takes the file as it is now, and runs again on it the changes made here
   * that it doesn't have yet; one that no longer applies (its task was deleted
   * elsewhere) is dropped, and its caller told.
   */
  private rebase(text: string): void {
    this.doc = parseWorkspace(text);
    this.unsaved = this.unsaved.filter((s) => {
      try {
        this.apply(s);
        return true;
      } catch (e) {
        s.failed = e;
        return false;
      }
    });
    for (const l of this.listeners) l.cb({ collection: "tasks", action: "reload", id: "" });
    for (const cb of this.reloadListeners) cb();
  }

  /** Changes made elsewhere since the last read or write: taken. */
  private async pull(): Promise<void> {
    const text = await this.persist?.changed?.();
    if (text != null) this.rebase(text);
  }

  /** Writes the changes made here; when the file changed elsewhere meanwhile, takes it and tries again. */
  private async push(): Promise<void> {
    if (!this.persist) {
      this.unsaved = [];
      return;
    }
    for (let i = 0; ; i++) {
      try {
        await this.persist.write(this.toText());
        this.unsaved = [];
        return;
      } catch (e) {
        if (!(e instanceof WorkspaceConflict) || i >= 5) throw e;
        this.rebase(e.text);
      }
    }
  }

  private async fresh(): Promise<void> {
    if (this.checkOnRead) await this.refresh();
  }

  // ---- the generic part: the schema's rules ----

  private rows(name: CollectionName): Row[] {
    return (this.doc as unknown as Record<string, Row[]>)[name] as Row[];
  }
  private get<T>(name: CollectionName, id: Id): T {
    const r = this.rows(name).find((x) => x.id === id);
    if (!r) throw new KedoError(404, `No ${name} record “${id}”.`);
    return r as unknown as T;
  }

  /** Refuses what a server would: an empty required field, a choice not offered, a missing reference, a duplicate. */
  private check(c: Def, r: Row): void {
    for (const [key, f] of Object.entries(c.fields as Record<string, schema.Field>)) {
      const v = r[key];
      if ("required" in f && f.required && isEmpty(v)) throw new KedoError(400, `${key}: cannot be blank.`);
      if (f.kind === "select" && !f.values.includes(v as string))
        throw new KedoError(400, `${key}: one of ${f.values.join(", ")}.`);
      if (f.kind === "relation" && f.to !== "users")
        for (const id of f.many ? ((v as string[]) ?? []) : v ? [v as string] : [])
          if (!this.rows(f.to).some((x) => x.id === id)) throw new KedoError(400, `${key}: no ${f.to} record “${id}”.`);
    }
    for (const u of c.unique) {
      if (u.unlessEmpty && isEmpty(r[u.unlessEmpty])) continue;
      const same = (x: Row) => u.fields.every((k) => x[k] === r[k]);
      if (this.rows(c.name).some((x) => x.id !== r.id && same(x)))
        throw new KedoError(400, `${u.fields.join(", ")}: value must be unique.`);
    }
  }

  private insert<T>(name: CollectionName, values: Partial<T>, id: Id = newId()): T {
    const c = def(name);
    if (this.rows(name).some((x) => x.id === id)) throw new KedoError(400, "id: value must be unique.");
    const r = schema.blank(c, id, values as Partial<Row>);
    this.check(c, r);
    this.rows(name).push(r);
    return r as unknown as T;
  }

  private change<T>(name: CollectionName, id: Id, patch: Partial<T>): T {
    const c = def(name);
    const rows = this.rows(name);
    const i = rows.findIndex((x) => x.id === id);
    if (i < 0) throw new KedoError(404, `No ${name} record “${id}”.`);
    const next = schema.applyPatch(c, rows[i] as Row, patch as Partial<Row>);
    this.check(c, next);
    rows[i] = next;
    return next as unknown as T;
  }

  /** Deletes records, and what the schema says goes with them; clears the references that stay. */
  private remove(name: CollectionName, ids: Iterable<Id>): Event[] {
    const gone = new Map<CollectionName, Set<Id>>();
    const queue: [CollectionName, Id][] = [...ids].map((id) => [name, id]);
    while (queue.length) {
      const [n, id] = queue.pop() as [CollectionName, Id];
      const set = gone.get(n) ?? new Set<Id>();
      if (set.has(id)) continue;
      set.add(id);
      gone.set(n, set);
      for (const ref of schema.referencesTo(ANY_DEFS, n))
        if (ref.field.cascade)
          for (const r of this.rows(ref.from.name)) {
            const v = r[ref.key];
            if (ref.field.many ? (v as string[]).includes(id) : v === id) queue.push([ref.from.name, r.id]);
          }
    }
    const events: Event[] = [];
    for (const [n, set] of gone)
      if (n === "tasks" || n === "dependencies" || n === "entries")
        for (const r of this.rows(n))
          if (set.has(r.id))
            events.push({ collection: n, action: "delete", id: r.id, projectId: this.projectOf(n, r) });
    const doc = this.doc as unknown as Record<string, Row[]>;
    for (const [n, set] of gone) doc[n] = this.rows(n).filter((r) => !set.has(r.id));
    // References that stay: cleared.
    for (const [n, set] of gone)
      for (const ref of schema.referencesTo(ANY_DEFS, n)) {
        const rows = this.rows(ref.from.name);
        rows.forEach((r, i) => {
          const v = r[ref.key];
          if (ref.field.many && Array.isArray(v) && v.some((x) => set.has(x)))
            rows[i] = { ...r, [ref.key]: v.filter((x) => !set.has(x)) };
          else if (!ref.field.many && typeof v === "string" && set.has(v)) rows[i] = { ...r, [ref.key]: null };
        });
      }
    return events;
  }

  private projectOf(name: CollectionName, r: Row): string | null {
    if (name === "tasks" || name === "dependencies") return r.projectId as string;
    if (name === "entries") return this.projectOfTask(r.taskId as string | null);
    return null;
  }
  private projectOfTask(taskId: Id | null): string | null {
    return taskId ? ((this.rows("tasks").find((t) => t.id === taskId)?.projectId as string) ?? null) : null;
  }

  /**
   * Runs a change all or nothing (on an error the workspace is as it was),
   * writes the file, tells subscribers. One at a time, in order. Changes made
   * elsewhere are taken first; if the file changes again before the write, the
   * change is run again on the newer copy, and its result is the one returned.
   * A failed write throws to the caller; the change stays in memory, written
   * with the next one (or save()).
   */
  private tx<T>(fn: () => { result: T; events?: Event[] }): Promise<T> {
    return this.serial(async () => {
      await this.pull();
      const step: Step = { fn };
      this.apply(step);
      this.unsaved.push(step);
      await this.push();
      if (step.failed) throw step.failed;
      const out = step.out as { result: T; events?: Event[] };
      for (const e of out.events ?? [])
        for (const l of this.listeners)
          if (l.projectId === e.projectId) l.cb({ collection: e.collection, action: e.action, id: e.id });
      return clone(out.result);
    });
  }
  private ev(collection: Event["collection"], action: string, r: unknown): Event {
    const row = r as Row;
    return { collection, action, id: row.id, projectId: this.projectOf(collection, row) };
  }

  // ---- projects ----
  async listProjects(): Promise<Project[]> {
    await this.fresh();
    return clone(this.doc.projects.filter((p) => !p.archived).sort(by((p) => p.name)));
  }

  createProject(input: { name: string; startAt?: EpochMin | null; timezone?: string }): Promise<Project> {
    return this.tx(() => ({
      result: this.insert<Project>("projects", {
        name: input.name,
        startAt: input.startAt ?? null,
        timezone: input.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
        defaultMode: "auto",
      }),
    }));
  }

  renameProject(id: string, name: string): Promise<Project> {
    return this.updateProject(id, { name });
  }

  updateProject(
    id: string,
    patch: { name?: string; startAt?: EpochMin | null; timezone?: string; icsToken?: string | null },
  ): Promise<Project> {
    return this.tx(() => ({ result: this.change<Project>("projects", id, patch) }));
  }

  /** Deletes a project; its tasks, links and their entries go with it. */
  deleteProject(id: string): Promise<void> {
    return this.tx(() => {
      this.get("projects", id);
      return { result: undefined, events: this.remove("projects", [id]) };
    });
  }

  async loadProject(projectId: string): Promise<ProjectData> {
    await this.fresh();
    const project = this.get<Project>("projects", projectId);
    const tasks = this.doc.tasks.filter((t) => t.projectId === projectId);
    const ids = new Set(tasks.map((t) => t.id));
    const mine = this.doc.entries.filter((e) => e.taskId && ids.has(e.taskId)).sort(by((e) => e.at));
    return clone({
      project,
      tasks: [...tasks].sort(by((t) => t.sort)).map(withLead),
      deps: this.doc.dependencies.filter((d) => d.projectId === projectId),
      logs: mine.filter(isLog).map(entryToLog),
      amounts: mine.filter((e) => e.unit !== ""),
    });
  }

  async loadAll(): Promise<{ projects: Project[]; tasks: Task[]; deps: Dependency[]; logs: TimeLog[] }> {
    await this.fresh();
    const projects = await this.listProjects();
    const open = new Set(projects.map((p) => p.id));
    const tasks = this.doc.tasks.filter((t) => open.has(t.projectId));
    const ids = new Set(tasks.map((t) => t.id));
    return clone({
      projects,
      tasks: [...tasks].sort(by((t) => t.sort)).map(withLead),
      deps: this.doc.dependencies.filter((d) => open.has(d.projectId)),
      logs: this.doc.entries
        .filter((e) => e.taskId && ids.has(e.taskId) && isLog(e))
        .sort(by((e) => e.at))
        .map(entryToLog),
    });
  }

  async subscribeProject(projectId: string, cb: (e: ChangeEvent) => void): Promise<() => Promise<void>> {
    const l = { projectId, cb };
    this.listeners.add(l);
    return async () => {
      this.listeners.delete(l);
    };
  }

  async setCalendarLink(_projectId: Id, _change: unknown, _now?: EpochMin): Promise<Project> {
    throw new KedoError(400, NO_FEED);
  }

  calendarUrl(_token: string): string {
    throw new KedoError(400, NO_FEED);
  }

  // ---- tasks ----
  applyPatches(
    tasks: readonly { id: string; patch: TaskPatch }[],
    logs: readonly { id: string; patch: LogPatch }[] = [],
  ): Promise<void> {
    return this.tx(() => ({
      result: undefined,
      events: [
        ...tasks.map((u) => this.ev("tasks", "update", this.change("tasks", u.id, storedTaskPatch(u.patch)))),
        ...logs.map((u) => this.ev("entries", "update", this.change("entries", u.id, logToEntryPatch(u.patch)))),
      ],
    }));
  }

  createTask(projectId: string, patch: TaskPatch & { name: string; sort: string }): Promise<Task> {
    return this.tx(() => {
      const t = this.insert<StoredTask>("tasks", { ...storedTaskPatch(patch), projectId });
      return { result: withLead(t), events: [this.ev("tasks", "create", t)] };
    });
  }

  updateTask(id: string, patch: TaskPatch): Promise<Task> {
    return this.tx(() => {
      const t = this.change<StoredTask>("tasks", id, storedTaskPatch(patch));
      return { result: withLead(t), events: [this.ev("tasks", "update", t)] };
    });
  }

  /** Deletes a task: its subtasks, stored days, links and entries go with it. */
  deleteTask(id: string): Promise<void> {
    return this.tx(() => {
      this.get("tasks", id);
      return { result: undefined, events: this.remove("tasks", [id]) };
    });
  }

  deleteTasks(ids: readonly Id[]): Promise<void> {
    return this.tx(() => ({
      result: undefined,
      events: this.remove(
        "tasks",
        ids.filter((id) => this.doc.tasks.some((t) => t.id === id)),
      ),
    }));
  }

  writeTimes(updates: readonly { id: string; start: EpochMin; end: EpochMin }[]): Promise<void> {
    return this.tx(() => ({
      result: undefined,
      events: updates.map((u) =>
        this.ev("tasks", "update", this.change("tasks", u.id, { start: u.start, end: u.end })),
      ),
    }));
  }

  setTaskKeys(keys: ReadonlyMap<Id, string>): Promise<void> {
    return this.updateTasks([...keys].map(([id, key]) => ({ id, patch: { key } })));
  }

  updateTasks(updates: readonly { id: Id; patch: TaskPatch }[]): Promise<void> {
    return this.tx(() => ({
      result: undefined,
      events: updates.map((u) => this.ev("tasks", "update", this.change("tasks", u.id, storedTaskPatch(u.patch)))),
    }));
  }

  writeRoutineFields(
    updates: readonly { id: Id; icsRrule?: string; icsDtstart?: string; occursOn?: string }[],
  ): Promise<void> {
    return this.tx(() => ({
      result: undefined,
      events: updates.map(({ id, ...fields }) => this.ev("tasks", "update", this.change("tasks", id, fields))),
    }));
  }

  createRecords(projectId: Id, tasks: readonly Task[], deps: readonly Dependency[]): Promise<void> {
    return this.tx(() => {
      this.get("projects", projectId);
      // All first, without their parents (a part may come before its day), then the parents.
      const made = tasks.map((t) =>
        this.insert<StoredTask>(
          "tasks",
          {
            ...storedTaskPatch(taskAsPatch(t)),
            projectId,
            start: t.start ?? null,
            end: t.end ?? null,
            parentId: null,
            occurrenceOf: null,
          },
          t.id,
        ),
      );
      for (const t of tasks)
        this.change<StoredTask>("tasks", t.id, { parentId: t.parentId ?? null, occurrenceOf: t.occurrenceOf ?? null });
      for (const d of deps) this.insert<Dependency>("dependencies", { ...d, projectId }, d.id);
      return { result: undefined, events: made.map((t) => this.ev("tasks", "create", t)) };
    });
  }

  applyImport(
    projectId: Id,
    diff: ImportDiff,
    opts: { deleteMissing: boolean; personColor: (n: number) => string },
  ): Promise<{ created: number; updated: number; deleted: number }> {
    return this.tx(() => {
      this.get("projects", projectId);
      if (diff.project.changes.length)
        this.change<Project>("projects", projectId, {
          name: diff.project.name,
          startAt: diff.project.startAt,
          timezone: diff.project.timezone,
        });
      const n = this.doc.people.length;
      for (const [i, name] of diff.newPeople.entries())
        this.insert<Person>("people", { name, color: opts.personColor(n + i) });
      for (const name of diff.newTags) this.insert<Tag>("tags", { name, color: "" });
      const personId = new Map(this.doc.people.map((p) => [p.name.trim().toLowerCase(), p.id]));
      const tagId = new Map(this.doc.tags.map((t) => [t.name.trim().toLowerCase(), t.id]));

      const ids: Record<string, Id> = { ...diff.matched };
      for (const t of diff.create) ids[t.key] = newId();
      // New tasks first without their parents (a parent may come later in the list), then the parents.
      for (const t of diff.create)
        this.insert<StoredTask>(
          "tasks",
          { ...storedTaskPatch(importTaskPatch(t, ids, personId, tagId)), parentId: null, projectId },
          ids[t.key],
        );
      for (const t of diff.create)
        this.change<StoredTask>("tasks", ids[t.key] as Id, {
          parentId: t.parentKey ? (ids[t.parentKey] ?? null) : null,
        });
      for (const u of diff.update)
        this.change("tasks", u.id, storedTaskPatch(importTaskPatch(u.task, ids, personId, tagId)));
      this.remove("dependencies", diff.depsRemove);
      for (const d of diff.depsUpdate)
        this.change<Dependency>("dependencies", d.id, { type: d.type, lagMin: d.lagMin });
      for (const a of diff.depsAdd)
        this.insert<Dependency>("dependencies", {
          projectId,
          predId: ids[a.pred] as Id,
          succId: ids[a.succ] as Id,
          type: a.type,
          lagMin: a.lagMin,
        });
      const events = opts.deleteMissing
        ? this.remove(
            "tasks",
            diff.remove.map((r) => r.id),
          )
        : [];
      return {
        result: {
          created: diff.create.length,
          updated: diff.update.length,
          deleted: opts.deleteMissing ? diff.remove.length : 0,
        },
        events: [...events, { collection: "tasks", action: "update", id: "", projectId }],
      };
    });
  }

  // ---- links ----
  createDep(projectId: string, d: Pick<Dependency, "predId" | "succId" | "type" | "lagMin">): Promise<Dependency> {
    return this.tx(() => {
      const dep = this.insert<Dependency>("dependencies", { ...d, projectId });
      return { result: dep, events: [this.ev("dependencies", "create", dep)] };
    });
  }

  updateDep(id: string, patch: DepPatch): Promise<Dependency> {
    return this.tx(() => {
      const dep = this.change<Dependency>("dependencies", id, patch);
      return { result: dep, events: [this.ev("dependencies", "update", dep)] };
    });
  }

  deleteDep(id: string): Promise<void> {
    return this.tx(() => {
      this.get("dependencies", id);
      return { result: undefined, events: this.remove("dependencies", [id]) };
    });
  }

  // ---- people and tags ----
  async listPeople(): Promise<Person[]> {
    await this.fresh();
    return clone(
      [...this.doc.people].sort(
        by(
          (p) => (p.isSelf ? 0 : 1),
          (p) => p.name,
        ),
      ),
    );
  }

  createPerson(name: string, color: string): Promise<Person> {
    return this.tx(() => ({ result: this.insert<Person>("people", { name, color }) }));
  }

  updatePerson(id: string, patch: { name?: string; color?: string }): Promise<Person> {
    return this.tx(() => ({ result: this.change<Person>("people", id, patch) }));
  }

  async listTags(): Promise<Tag[]> {
    await this.fresh();
    return clone([...this.doc.tags].sort(by((t) => t.name)));
  }

  createTag(name: string, color = ""): Promise<Tag> {
    return this.tx(() => ({ result: this.insert<Tag>("tags", { name, color }) }));
  }

  updateTag(id: string, patch: { name?: string; color?: string }): Promise<Tag> {
    return this.tx(() => ({ result: this.change<Tag>("tags", id, patch) }));
  }

  /** Deletes a tag: it's taken off every task (the schema clears the references). */
  deleteTag(id: string): Promise<void> {
    return this.tx(() => {
      this.get("tags", id);
      return { result: undefined, events: this.remove("tags", [id]) };
    });
  }

  /** Merges tag `from` into `into`: every task with `from` gets `into` instead; `from` is deleted. */
  mergeTag(from: string, into: string): Promise<void> {
    return this.tx(() => {
      this.get("tags", from);
      this.get("tags", into);
      for (const t of this.doc.tasks)
        if (t.tagIds.includes(from))
          this.change<StoredTask>("tasks", t.id, { tagIds: t.tagIds.map((x) => (x === from ? into : x)) });
      return { result: undefined, events: this.remove("tags", [from]) };
    });
  }

  // ---- time logs: entries on a task ----
  async listRunning(): Promise<RunningLog[]> {
    await this.fresh();
    return clone(
      this.doc.entries
        .filter((e) => e.taskId && e.running)
        .sort(by((e) => -e.at))
        .map((e) => {
          const t = this.doc.tasks.find((x) => x.id === e.taskId);
          return { log: entryToLog(e), taskName: t?.name ?? "", projectId: t?.projectId ?? "" };
        }),
    );
  }

  createLog(input: { taskId: string; personId: string | null; startedAt: EpochMin } & LogPatch): Promise<TimeLog> {
    return this.tx(() => {
      const task = this.get<StoredTask>("tasks", input.taskId);
      const e = this.insert<Entry>("entries", {
        ...logToEntryPatch(input),
        taskId: input.taskId,
        trackerId: timeTracker(task, this.doc.trackers),
        running: false,
      });
      return { result: entryToLog(e), events: [this.ev("entries", "create", e)] };
    });
  }

  updateLog(id: string, patch: LogPatch): Promise<TimeLog> {
    return this.tx(() => {
      const e = this.change<Entry>("entries", id, logToEntryPatch(patch));
      return { result: entryToLog(e), events: [this.ev("entries", "update", e)] };
    });
  }

  deleteLog(id: string): Promise<void> {
    return this.deleteEntry(id);
  }

  /** Starts a timer on a task; the person's other running timers stop at the same minute. */
  startTimer(taskId: string, personId: string | null, at: EpochMin): Promise<TimeLog> {
    return this.tx(() => {
      const task = this.get<StoredTask>("tasks", taskId);
      const events: Event[] = [];
      const running = this.doc.entries.filter((x) => x.taskId && x.running && x.personId === personId);
      for (const e of running)
        events.push(
          this.ev("entries", "update", this.change("entries", e.id, { end: Math.max(at, e.at), running: false })),
        );
      const e = this.insert<Entry>("entries", {
        taskId,
        personId,
        at,
        trackerId: timeTracker(task, this.doc.trackers),
        running: true,
      });
      events.push(this.ev("entries", "create", e));
      return { result: entryToLog(e), events };
    });
  }

  // ---- entries and trackers ----
  async listEntries(range: { from?: EpochMin; to?: EpochMin; trackerId?: Id } = {}): Promise<Entry[]> {
    await this.fresh();
    const { from, to, trackerId } = range;
    return clone(
      this.doc.entries
        .filter(
          (e) =>
            (from === undefined || e.at >= from || (e.end != null && e.end >= from)) &&
            (to === undefined || e.at < to) &&
            (!trackerId || e.trackerId === trackerId),
        )
        .sort(by((e) => e.at)),
    );
  }

  createEntry(input: EntryPatch & { at: EpochMin }): Promise<Entry> {
    return this.tx(() => {
      const e = this.insert<Entry>("entries", input);
      return { result: e, events: [this.ev("entries", "create", e)] };
    });
  }

  updateEntry(id: Id, patch: EntryPatch): Promise<Entry> {
    return this.tx(() => {
      const e = this.change<Entry>("entries", id, patch);
      return { result: e, events: [this.ev("entries", "update", e)] };
    });
  }

  deleteEntry(id: Id): Promise<void> {
    return this.tx(() => {
      this.get("entries", id);
      return { result: undefined, events: this.remove("entries", [id]) };
    });
  }

  async listTrackers(): Promise<Tracker[]> {
    await this.fresh();
    return clone(
      [...this.doc.trackers].sort(
        by(
          (t) => t.sort,
          (t) => t.name,
        ),
      ),
    );
  }

  async readAll(): Promise<WorkspaceRecords> {
    await this.fresh();
    const { kedo: _k, version: _v, ...records } = clone(this.doc);
    return records;
  }

  addAll(records: WorkspaceRecords): Promise<void> {
    return this.tx(() => {
      for (const c of DEFS)
        for (const r of (records as unknown as Record<string, Row[]>)[c.name] ?? []) this.insert(c.name, r, r.id);
      return { result: undefined, events: [] };
    });
  }

  createTracker(t: TrackerPatch & { name: string }): Promise<Tracker> {
    return this.tx(() => ({ result: this.insert<Tracker>("trackers", { kind: "moment", ...t }) }));
  }

  updateTracker(id: Id, patch: TrackerPatch): Promise<Tracker> {
    return this.tx(() => ({ result: this.change<Tracker>("trackers", id, patch) }));
  }

  /** Deletes a tracker; its entries (and tasks that used it) stay, without it. */
  deleteTracker(id: Id): Promise<void> {
    return this.tx(() => {
      this.get("trackers", id);
      return { result: undefined, events: this.remove("trackers", [id]) };
    });
  }
}
