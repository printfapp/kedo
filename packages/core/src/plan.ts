// The *.kedo.yaml text format.
//
// A PlanDoc is the portable form of one project: tasks are addressed by
// stable keys instead of database ids, people and tags by name.
import { isMap, isSeq, parseDocument, visit, Document as YamlDocument } from "yaml";
import { parseDuration } from "./duration";
import { durationToken } from "./quickadd";
import { formatRepeat, parseRepeat } from "./repeat";
import { formatClock, formatLocal, localParts, parseClock, parseLocal, zonedEpoch } from "./time";
import type { ChecklistItem, DepType, EpochMin, ScheduleMode, TaskKind } from "./types";

export const PLAN_VERSION = 1;

export interface PlanTask {
  key: string;
  parentKey: string | null;
  name: string;
  kind: TaskKind;
  mode: ScheduleMode;
  durationMin: number;
  /** Manual: fixed start (`at`). Auto: start no earlier than (`not_before`). */
  pinnedStart: EpochMin | null;
  /** `who: Me` or `who: [Me, Alex]`: everyone on it, the lead first. */
  assignees: string[];
  tags: string[];
  notes: string;
  doneAt: EpochMin | null;
  /** Canonical repeat rule (core/repeat), or null. Needs a fixed start. */
  repeat: string | null;
  /** Routine: last date ("YYYY-MM-DD"), and dates left out. */
  repeatUntil: string | null;
  skipDates: string[];
  checklist: ChecklistItem[];
  /** `at: anytime`: never planned, logged when it happens. */
  anytime: boolean;
  /** `optional: true` — may or may not happen; `optional: skipped` — won't happen. */
  optional: boolean;
  skipped: boolean;
}

export interface PlanDep {
  pred: string;
  succ: string;
  type: DepType;
  lagMin: number;
}

export interface PlanDoc {
  project: { name: string; startAt: EpochMin | null; timezone: string };
  people: string[];
  tags: string[];
  /** Depth-first order; siblings in document order. */
  tasks: PlanTask[];
  deps: PlanDep[];
}

export interface PlanIssue {
  /** Where in the document, e.g. "tasks[1].tasks[0].after". */
  path: string;
  message: string;
}

// ---------- keys ----------

/** A key from a name: lower-case ASCII words joined by "-"; falls back to "task". */
export function slugify(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return s || "task";
}

/** Makes `base` unique against `taken` by appending -2, -3… and records it. */
export function uniqueKey(base: string, taken: Set<string>): string {
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
  taken.add(key);
  return key;
}

const KEY_RE = /^[a-z0-9][a-z0-9_-]*$/;

// ---------- parse ----------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const asList = (v: unknown): unknown[] => (v == null ? [] : Array.isArray(v) ? v : [v]);

export function parsePlan(text: string): { doc: PlanDoc | null; issues: PlanIssue[] } {
  const issues: PlanIssue[] = [];
  const issue = (path: string, message: string) => issues.push({ path, message });

  const ydoc = parseDocument(text, { prettyErrors: false });
  for (const e of ydoc.errors) issue(`line ${e.linePos?.[0]?.line ?? "?"}`, e.message);
  if (ydoc.errors.length) return { doc: null, issues };

  const root = ydoc.toJS() as unknown;
  if (!isObj(root)) {
    issue("", "The document must be a mapping with kedo, project and tasks.");
    return { doc: null, issues };
  }
  if (root.kedo !== PLAN_VERSION) issue("kedo", `Expected "kedo: ${PLAN_VERSION}".`);

  const timezone = typeof root.timezone === "string" && root.timezone ? root.timezone : "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    issue("timezone", `Unknown time zone "${timezone}".`);
    return { doc: null, issues };
  }

  const name = typeof root.project === "string" ? root.project.trim() : "";
  if (!name) issue("project", "A project name is required.");
  const startAt = root.start == null ? null : parseWhen(root.start, timezone, null);
  if (root.start != null && startAt == null)
    issue("start", `Can't read "${String(root.start)}". Use 2026-12-12 09:00.`);

  const people = asList(root.people).map(String);
  const tags = asList(root.tags).map(String);
  const tasks: PlanTask[] = [];
  const rawDeps: { path: string; succ: string; ref: string; type: DepType; lagMin: number; whole?: string }[] = [];
  const taken = new Set<string>();

  // Explicit keys first, so generated ones never steal them.
  const collectKeys = (list: unknown, path: string) => {
    asList(list).forEach((t, i) => {
      if (!isObj(t)) return;
      if (t.id != null) {
        const key = String(t.id);
        if (!KEY_RE.test(key)) issue(`${path}[${i}].id`, `"${key}" must be lower-case letters, digits, - or _.`);
        else if (taken.has(key)) issue(`${path}[${i}].id`, `Duplicate id "${key}".`);
        else taken.add(key);
      }
      collectKeys(t.tasks, `${path}[${i}].tasks`);
    });
  };
  collectKeys(root.tasks, "tasks");

  const walk = (list: unknown, path: string, parentKey: string | null) => {
    asList(list).forEach((raw, i) => {
      const p = `${path}[${i}]`;
      if (!isObj(raw)) {
        issue(p, "Each task must be a mapping with at least a name.");
        return;
      }
      const taskName = typeof raw.name === "string" ? raw.name.trim() : raw.name == null ? "" : String(raw.name);
      if (!taskName) issue(`${p}.name`, "A task needs a name.");
      const key = raw.id != null && KEY_RE.test(String(raw.id)) ? String(raw.id) : uniqueKey(slugify(taskName), taken);

      let durationMin = 0;
      if (raw.dur != null) {
        const d = typeof raw.dur === "number" ? raw.dur : parseDuration(String(raw.dur));
        if (d == null || d < 0) issue(`${p}.dur`, `Can't read duration "${String(raw.dur)}". Use 30m, 1h30 or 2d.`);
        else durationMin = d;
      }

      let mode: ScheduleMode = "auto";
      let pinnedStart: EpochMin | null = null;
      const anytime = raw.at === "anytime";
      if (raw.at === "later" || anytime) {
        mode = "manual"; // unscheduled: waits in the Inbox (later) or is logged when it happens (anytime)
      } else if (raw.at != null) {
        mode = "manual";
        pinnedStart = parseWhen(raw.at, timezone, startAt);
        if (pinnedStart == null) issue(`${p}.at`, `Can't read "${String(raw.at)}". Use 10:00 or 2026-12-12 10:00.`);
      } else if (raw.not_before != null) {
        pinnedStart = parseWhen(raw.not_before, timezone, startAt);
        if (pinnedStart == null) issue(`${p}.not_before`, `Can't read "${String(raw.not_before)}".`);
      }

      const assignees = asList(raw.who).map(String).filter(Boolean);
      for (const a of assignees) if (!people.includes(a)) people.push(a);
      const taskTags = asList(raw.tags).map(String);
      for (const t of taskTags) if (!tags.includes(t)) tags.push(t);

      let doneAt: EpochMin | null = null;
      if (raw.done === true) doneAt = startAt ?? 0;
      else if (raw.done != null && raw.done !== false) {
        doneAt = parseWhen(raw.done, timezone, startAt);
        if (doneAt == null) issue(`${p}.done`, `Use done: true or a date-time.`);
      }

      let repeat: string | null = null;
      if (raw.repeat != null) {
        const rule = parseRepeat(String(raw.repeat));
        if (!rule)
          issue(
            `${p}.repeat`,
            `Can't read "${String(raw.repeat)}". Use daily, weekdays, weekly, monthly, every 5d or mon,wed.`,
          );
        else if (mode !== "manual" || pinnedStart == null)
          issue(`${p}.repeat`, 'A repeating task needs a fixed start, e.g. at: "07:30".');
        else repeat = formatRepeat(rule);
      }
      const checklist = asList(raw.check).map((c) => {
        const text = String(c);
        const done = /^\[x\]\s*/i.test(text);
        return { text: text.replace(/^\[[x ]\]\s*/i, "").trim(), done };
      });

      tasks.push({
        key,
        parentKey,
        name: taskName,
        kind: raw.milestone === true ? "milestone" : "task",
        mode,
        durationMin: raw.milestone === true ? 0 : durationMin,
        pinnedStart,
        assignees,
        tags: taskTags,
        notes: raw.notes == null ? "" : String(raw.notes),
        doneAt,
        repeat,
        repeatUntil:
          raw.until == null
            ? null
            : String(raw.until instanceof Date ? raw.until.toISOString().slice(0, 10) : raw.until),
        skipDates: asList(raw.skip).map((d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d))),
        checklist,
        anytime,
        optional: raw.optional === true || raw.optional === "skipped",
        skipped: raw.optional === "skipped",
      });
      if (raw.optional != null && raw.optional !== true && raw.optional !== false && raw.optional !== "skipped")
        issue(`${p}.optional`, "Use optional: true, or optional: skipped when it won't happen.");

      asList(raw.after).forEach((a, j) => {
        const dep = parseAfter(String(a));
        if (dep) rawDeps.push({ path: `${p}.after[${j}]`, succ: key, ...dep });
        else issue(`${p}.after[${j}]`, `Can't read "${String(a)}". Use sweep, ss:rice or rice+10m.`);
      });
      walk(raw.tasks, `${p}.tasks`, key);
    });
  };
  walk(root.tasks, "tasks", null);

  const keys = new Set(tasks.map((t) => t.key));
  const deps: PlanDep[] = [];
  for (const raw of rawDeps) {
    // "task-3" is the id task-3 when there is one (Chinese names get ids task, task-2, …),
    // not "task, 3 minutes early".
    const d = raw.whole && keys.has(raw.whole) ? { ...raw, ref: raw.whole, lagMin: 0 } : raw;
    if (!keys.has(d.ref)) issue(d.path, `No task with id "${d.ref}".`);
    else if (d.ref === d.succ) issue(d.path, "A task can't depend on itself.");
    else deps.push({ pred: d.ref, succ: d.succ, type: d.type, lagMin: d.lagMin });
  }

  if (issues.length) return { doc: null, issues };
  return { doc: { project: { name, startAt, timezone }, people, tags, tasks, deps }, issues };
}

const AFTER_TYPE_RE = /^(?:(fs|ss|ff|sf):)?(.+)$/i;

/**
 * "sweep", "ss:rice", "rice+10m", "buy-groceries", "buy-groceries-5m". Ids may
 * contain "-", so a trailing +/- is a lag only when what follows is a duration.
 */
function parseAfter(text: string): { ref: string; type: DepType; lagMin: number; whole?: string } | null {
  const m = AFTER_TYPE_RE.exec(text.trim());
  if (!m?.[2]) return null;
  const type = (m[1] ?? "FS").toUpperCase() as DepType;
  const body = m[2];
  if (KEY_RE.test(body)) {
    // Prefer a lag when the tail reads as one (rice-5m), else the whole thing is the id.
    const lag = /^(.+?)([+-])(\d[^+-]*)$/.exec(body);
    const d = lag ? parseDuration(lag[3] ?? "") : null;
    // Both readings are kept: an id that exists wins (see parsePlan).
    if (lag && d != null && KEY_RE.test(lag[1] ?? ""))
      return { ref: lag[1] as string, type, lagMin: lag[2] === "-" ? -d : d, whole: body };
    return { ref: body, type, lagMin: 0 };
  }
  const lag = /^(.+?)([+-])([^+-]+)$/.exec(body);
  const d = lag ? parseDuration(lag[3] ?? "") : null;
  if (!lag || d == null || !KEY_RE.test(lag[1] ?? "")) return null;
  return { ref: lag[1] as string, type, lagMin: lag[2] === "-" ? -d : d };
}

/** "10:00" (on the project start's day) or "2026-12-12 10:00"; YAML may hand us a Date. */
function parseWhen(v: unknown, timeZone: string, startAt: EpochMin | null): EpochMin | null {
  if (v instanceof Date) return Math.floor(v.getTime() / 60000);
  const s = String(v).trim();
  const clock = parseClock(s);
  if (clock != null) {
    if (startAt == null) return null;
    const d = localParts(startAt, timeZone);
    return zonedEpoch(d.year, d.month, d.day, Math.floor(clock / 60), clock % 60, timeZone);
  }
  return parseLocal(s, timeZone);
}

// ---------- serialize ----------

/** The plan as a plain object: the YAML document's data, also usable as JSON. */
export function planObject(doc: PlanDoc): Record<string, unknown> {
  const tz = doc.project.timezone;
  const startDay = doc.project.startAt == null ? null : formatLocal(doc.project.startAt, tz).slice(0, 10);
  const when = (t: EpochMin) => {
    const full = formatLocal(t, tz);
    return startDay && full.startsWith(startDay) ? formatClock(t, tz) : full;
  };

  const depsBySucc = new Map<string, PlanDep[]>();
  for (const d of doc.deps) depsBySucc.set(d.succ, [...(depsBySucc.get(d.succ) ?? []), d]);
  const children = new Map<string | null, PlanTask[]>();
  for (const t of doc.tasks) children.set(t.parentKey, [...(children.get(t.parentKey) ?? []), t]);

  const node = (t: PlanTask): Obj => {
    const o: Obj = { id: t.key, name: t.name };
    if (t.kind === "milestone") o.milestone = true;
    else if (!children.has(t.key) || t.durationMin) o.dur = durationToken(t.durationMin);
    if (t.assignees.length) o.who = t.assignees.length === 1 ? t.assignees[0] : t.assignees;
    if (t.tags.length) o.tags = t.tags;
    const kids = children.get(t.key);
    const after = (depsBySucc.get(t.key) ?? []).map((d) => {
      const type = d.type === "FS" ? "" : `${d.type.toLowerCase()}:`;
      const lag = d.lagMin ? `${d.lagMin > 0 ? "+" : "-"}${durationToken(Math.abs(d.lagMin))}` : "";
      return `${type}${d.pred}${lag}`;
    });
    if (after.length) o.after = after.length === 1 ? after[0] : after;
    if (t.pinnedStart != null) o[t.mode === "manual" ? "at" : "not_before"] = when(t.pinnedStart);
    else if (t.anytime) o.at = "anytime";
    else if (t.mode === "manual" && !kids?.length) o.at = "later";
    if (t.repeat) o.repeat = t.repeat;
    if (t.repeat && t.repeatUntil) o.until = t.repeatUntil;
    if (t.repeat && t.skipDates.length) o.skip = t.skipDates;
    if (t.optional) o.optional = t.skipped ? "skipped" : true;
    if (t.checklist.length) o.check = t.checklist.map((c) => (c.done ? `[x] ${c.text}` : c.text));
    if (t.doneAt != null) o.done = when(t.doneAt);
    if (t.notes) o.notes = t.notes;
    if (kids?.length) o.tasks = kids.map(node);
    return o;
  };

  const out: Obj = { kedo: PLAN_VERSION, project: doc.project.name };
  if (doc.project.startAt != null) out.start = formatLocal(doc.project.startAt, tz);
  out.timezone = tz;
  if (doc.people.length) out.people = doc.people;
  if (doc.tags.length) out.tags = doc.tags;
  out.tasks = (children.get(null) ?? []).map(node);
  return out;
}

export function stringifyPlan(doc: PlanDoc): string {
  const ydoc = new YamlDocument(planObject(doc));
  // Compact: leaf tasks and short lists on one line, like the format's example.
  visit(ydoc, {
    Map(_, n) {
      if (!n.items.some((p) => (p.key as { value?: unknown })?.value === "tasks") && n.items.length <= 8) {
        const isTask = n.items.some((p) => (p.key as { value?: unknown })?.value === "name");
        if (isTask) n.flow = true;
      }
    },
    Seq(_, n) {
      if (n.items.every((i) => !isMap(i) && !isSeq(i))) n.flow = true;
    },
  });
  return ydoc.toString({ lineWidth: 0, flowCollectionPadding: true });
}
