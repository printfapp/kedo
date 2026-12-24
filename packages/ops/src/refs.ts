// Finding things by what a person (or Claude) types: projects by name or id,
// tasks by WBS number ("1.2"), text id ("sweep"), record id or name.
// Ambiguous or missing references fail with the candidates listed.
import {
  addLocalDays,
  dayOn,
  dayTaskFor,
  type EpochMin,
  type Id,
  localDate,
  type Person,
  type Project,
  parseDay,
  parseLocal,
  resolveAt,
  startOfLocalDay,
  type Task,
} from "@kedo/core";
import type { Loaded } from "./project";

export type OpErrorCode = "not_found" | "ambiguous" | "invalid" | "auth";

export class OpError extends Error {
  constructor(
    readonly code: OpErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "OpError";
  }
}

const norm = (s: string) => s.trim().toLowerCase();

function pick<T>(
  items: readonly T[],
  ref: string,
  kind: string,
  label: (t: T) => string,
  keys: ((t: T) => string | null)[],
): T {
  const r = norm(ref);
  if (!r) throw new OpError("invalid", `Give a ${kind}.`);
  // Exact matches on any key, in order of precedence.
  for (const key of keys) {
    const hits = items.filter((t) => {
      const k = key(t);
      return k != null && norm(k) === r;
    });
    if (hits.length === 1) return hits[0] as T;
    if (hits.length > 1) throw ambiguous(kind, ref, hits.map(label));
  }
  // Then a unique prefix, then a unique substring of the name.
  for (const test of [(s: string) => s.startsWith(r), (s: string) => s.includes(r)]) {
    const hits = items.filter((t) => keys.some((key) => test(norm(key(t) ?? ""))));
    if (hits.length === 1) return hits[0] as T;
    if (hits.length > 1) throw ambiguous(kind, ref, hits.map(label));
  }
  throw new OpError("not_found", `No ${kind} “${ref}”.`);
}

const ambiguous = (kind: string, ref: string, labels: string[]) =>
  new OpError(
    "ambiguous",
    `“${ref}” matches ${labels.length} ${kind}s: ${labels.slice(0, 8).join("; ")}${labels.length > 8 ? "; …" : ""}. Be more specific.`,
  );

export function findProject(projects: readonly Project[], ref: string): Project {
  return pick(projects, ref, "project", (p) => p.name, [(p) => p.id, (p) => p.name]);
}

/** Start of a local day from "today", "tomorrow", "yesterday", "mon", "12-24", "2026-12-24". */
export function parseDayStart(text: string | undefined, now: EpochMin, tz: string): EpochMin {
  const s = (text ?? "today").trim();
  const iso = parseLocal(s, tz);
  if (iso != null) return startOfLocalDay(iso, tz);
  if (s.toLowerCase() === "yesterday" || s === "昨天") return addLocalDays(now, -1, tz);
  const day = parseDay(s);
  if (!day) throw new OpError("invalid", `Can't read day “${s}”. Use today, tomorrow, mon, 12-24 or 2026-12-24.`);
  return startOfLocalDay(resolveAt({ day, time: null, endTime: null }, now, tz).start, tz);
}

/**
 * A task by WBS number, text id, record id or (unique) name. A routine's day is
 * `<routine or part>@<day>`, e.g. `wake@today`, `4@tomorrow`, `早上起床@12-10`.
 */
export function findTask(l: Loaded, ref: string, now: EpochMin = Math.floor(Date.now() / 60000)): Task {
  const at = ref.lastIndexOf("@");
  if (at > 0) {
    const tz = l.data.project.timezone;
    const template = findTask(l, ref.slice(0, at), now);
    let routine: Task | undefined = template;
    while (routine && !routine.repeat) routine = routine.parentId ? l.byId.get(routine.parentId) : undefined;
    if (!routine) throw new OpError("invalid", `“${template.name}” isn't a routine, so it has no days.`);
    const date = localDate(parseDayStart(ref.slice(at + 1), now, tz), tz);
    const day = dayOn(l.data.tasks, l.data.deps, routine.id, date, tz);
    const t = day && dayTaskFor(day, template.id, l.parts.parts.get(routine.id) ?? []);
    if (!t) throw new OpError("not_found", `“${routine.name}” has no day on ${date}.`);
    return t;
  }
  const label = (t: Task) => `${l.wbs.get(t.id) ?? "?"} ${t.name}`;
  const wbs = l.ordered.find((t) => l.wbs.get(t.id) === ref.trim());
  if (wbs) return wbs;
  return pick(l.ordered, ref, "task", label, [(t) => t.id, (t) => t.key, (t) => t.name]);
}

/** A person by name (or id); null when not found. */
export function findPerson(people: readonly Person[], ref: string): Person | null {
  const r = norm(ref);
  if (r === "me") return people.find((p) => p.isSelf) ?? null;
  return people.find((p) => p.id === ref || norm(p.name) === r) ?? null;
}

export const taskLabel = (l: Loaded, id: Id) => `${l.wbs.get(id) ?? "?"} ${l.byId.get(id)?.name ?? "?"}`;
