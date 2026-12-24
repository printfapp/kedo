// Flat exports of a scheduled project: CSV (the task grid) and ICS (calendar).
import { formatDuration } from "./duration";
import { formatLocal } from "./time";
import { assigneesOf, type Dependency, type EpochMin, type Id, type Person, type Tag, type Task } from "./types";

export interface FlatInput {
  /** Grid order. */
  tasks: readonly Task[];
  deps: readonly Dependency[];
  /** Computed times (the engine's, or the cached start/end). */
  times: ReadonlyMap<Id, { start: EpochMin; end: EpochMin }>;
  wbs: ReadonlyMap<Id, string>;
  people: readonly Person[];
  tags: readonly Tag[];
  timezone: string;
}

const csvField = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const unscheduled = (t: Task) => t.mode === "manual" && t.pinnedStart == null;

/** The task grid as CSV: one row per task, times in the project's time zone. */
export function tasksToCsv(p: FlatInput): string {
  const person = new Map(p.people.map((x) => [x.id, x.name]));
  const tag = new Map(p.tags.map((x) => [x.id, x.name]));
  const parents = new Set(p.tasks.map((t) => t.parentId).filter(Boolean));
  const preds = new Map<Id, string[]>();
  for (const d of p.deps) {
    const w = p.wbs.get(d.predId);
    if (!w) continue;
    const lag = d.lagMin ? `${d.lagMin > 0 ? "+" : "-"}${formatDuration(Math.abs(d.lagMin)).replace(/ /g, "")}` : "";
    preds.set(d.succId, [...(preds.get(d.succId) ?? []), `${w}${d.type === "FS" ? "" : d.type}${lag}`]);
  }
  const rows = [
    ["WBS", "Name", "Start", "End", "Duration (min)", "Who", "Tags", "Scheduling", "Predecessors", "Done", "Notes"],
  ];
  for (const t of p.tasks) {
    const tt = p.times.get(t.id);
    const later = unscheduled(t) && !parents.has(t.id);
    rows.push([
      p.wbs.get(t.id) ?? "",
      t.name,
      tt && !later ? formatLocal(tt.start, p.timezone) : "",
      tt && !later ? formatLocal(tt.end, p.timezone) : "",
      String(parents.has(t.id) && tt ? tt.end - tt.start : t.durationMin),
      assigneesOf(t)
        .map((id) => person.get(id) ?? "")
        .join(", "),
      t.tagIds.map((id) => tag.get(id) ?? "").join(" "),
      parents.has(t.id) ? "summary" : t.kind === "milestone" ? "milestone" : later ? "later" : t.mode,
      (preds.get(t.id) ?? []).join(" "),
      t.doneAt != null ? formatLocal(t.doneAt, p.timezone) : "",
      t.notes,
    ]);
  }
  return `${rows.map((r) => r.map(csvField).join(",")).join("\r\n")}\r\n`;
}

// ---------- ICS (RFC 5545) ----------

const icsTime = (t: EpochMin) => `${new Date(t * 60000).toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`; // 20261212T090000Z
const icsText = (s: string) =>
  s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Folds lines longer than 75 octets (UTF-8), as RFC 5545 asks. */
export const utf8Length = (s: string) => {
  let n = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
};

function fold(line: string): string {
  if (utf8Length(line) <= 75) return line;
  const out: string[] = [];
  let cur = "";
  let len = 0;
  for (const ch of line) {
    const n = utf8Length(ch);
    if (len + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
      len = 0;
    }
    cur += ch;
    len += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

/**
 * Scheduled leaf tasks as calendar events (summaries and Inbox tasks left out).
 * UIDs are stable, so re-importing into a calendar updates instead of duplicating.
 */
export function tasksToIcs(p: FlatInput & { projectName: string; now: EpochMin }): string {
  const person = new Map(p.people.map((x) => [x.id, x.name]));
  const tag = new Map(p.tags.map((x) => [x.id, x.name]));
  const parents = new Set(p.tasks.map((t) => t.parentId).filter(Boolean));
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//kedo//kedo//EN",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${icsText(p.projectName)}`,
    `X-WR-TIMEZONE:${p.timezone}`,
  ];
  for (const t of p.tasks) {
    const tt = p.times.get(t.id);
    if (!tt || parents.has(t.id) || unscheduled(t)) continue;
    const who = assigneesOf(t)
      .map((id) => person.get(id))
      .filter(Boolean)
      .join(", ");
    const tags = t.tagIds.map((id) => tag.get(id)).filter(Boolean);
    const desc = [who && `Who: ${who}`, tags.length && `Tags: ${tags.map((x) => `#${x}`).join(" ")}`, t.notes]
      .filter(Boolean)
      .join("\n");
    lines.push(
      "BEGIN:VEVENT",
      `UID:${t.id}@kedo`,
      `DTSTAMP:${icsTime(p.now)}`,
      `DTSTART:${icsTime(tt.start)}`,
      `DTEND:${icsTime(Math.max(tt.end, tt.start))}`,
      `SUMMARY:${icsText(`${t.kind === "milestone" ? "◆ " : ""}${t.name}`)}`,
    );
    if (desc) lines.push(`DESCRIPTION:${icsText(desc)}`);
    if (tags.length) lines.push(`CATEGORIES:${tags.map((x) => icsText(x ?? "")).join(",")}`);
    lines.push("TRANSP:OPAQUE", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(fold).join("\r\n")}\r\n`;
}
