// Time reports — planned vs actual minutes by tag, person or tag × person
// over a time range.
import { formatDuration } from "./duration";
import { assigneesOf, type Entry, type EpochMin, type Id, type Task, type TimeLog } from "./types";

export type GroupBy = "tag" | "person" | "tagPerson";
export type Measure = "planned" | "actual" | "both";

export type ReportTask = Pick<
  Task,
  "id" | "kind" | "mode" | "pinnedStart" | "assigneeId" | "tagIds" | "start" | "end" | "durationMin" | "doneAt"
> & { assigneeIds?: Id[] };
export type ReportLog = Pick<TimeLog, "taskId" | "personId" | "startedAt" | "endedAt">;

export interface ReportInput {
  /** Leaf tasks with computed start/end (summaries would double count). */
  tasks: readonly ReportTask[];
  logs: readonly ReportLog[];
  from: EpochMin;
  to: EpochMin;
  groupBy: GroupBy;
  /** End for running timers. */
  now: EpochMin;
}

export interface Minutes {
  plannedMin: number;
  actualMin: number;
}

export interface ReportRow extends Minutes {
  /** null = untagged (when grouping by tag). */
  tagId: Id | null;
  /** null = unassigned (when grouping by person). */
  personId: Id | null;
  /** The tasks behind this row, with their minutes in the range (for drill-down). */
  tasks: ({ id: Id } & Minutes)[];
}

export interface Report {
  rows: ReportRow[];
  /**
   * Grand total. By tag: clock time, each minute counted once (a task with two
   * tags appears in both rows, so rows can add up to more). By person (or tag ×
   * person): person-time, so a 1h task for two people counts 2h.
   */
  total: Minutes;
}

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** Manual with no start: waiting in the Inbox, so it has no planned time yet. */
const unscheduled = (t: ReportTask) => t.mode === "manual" && t.pinnedStart == null;

export function buildReport({ tasks, logs, from, to, groupBy, now }: ReportInput): Report {
  const rows = new Map<string, ReportRow & { byTask: Map<Id, { id: Id } & Minutes> }>();
  const byTask = new Map(tasks.map((t) => [t.id, t]));
  const total = { plannedMin: 0, actualMin: 0 };

  const add = (task: ReportTask, personId: Id | null, field: keyof Minutes, min: number) => {
    if (min <= 0) return;
    total[field] += min;
    const tagIds: (Id | null)[] = groupBy === "person" ? [null] : task.tagIds.length ? task.tagIds : [null];
    for (const tagId of tagIds) {
      const pid = groupBy === "tag" ? null : personId;
      const k = `${tagId ?? ""}|${pid ?? ""}`;
      let row = rows.get(k);
      if (!row) {
        row = { tagId, personId: pid, plannedMin: 0, actualMin: 0, tasks: [], byTask: new Map() };
        rows.set(k, row);
      }
      row[field] += min;
      let tm = row.byTask.get(task.id);
      if (!tm) {
        tm = { id: task.id, plannedMin: 0, actualMin: 0 };
        row.byTask.set(task.id, tm);
      }
      tm[field] += min;
    }
  };

  for (const t of tasks) {
    if (t.kind === "milestone" || unscheduled(t) || t.start == null || t.end == null) continue;
    const min = overlap(t.start, t.end, from, to);
    // Everyone on a task is busy for all of it: by person, each gets the full time.
    const who = groupBy === "tag" ? [null] : assigneesOf(t);
    for (const p of who.length ? who : [null]) add(t, p, "plannedMin", min);
  }
  for (const l of logs) {
    const t = byTask.get(l.taskId);
    if (!t) continue;
    add(t, l.personId ?? t.assigneeId, "actualMin", overlap(l.startedAt, l.endedAt ?? now, from, to));
  }

  const sorted = [...rows.values()]
    .map(({ byTask: m, ...r }) => ({
      ...r,
      tasks: [...m.values()].sort((a, b) => b.plannedMin + b.actualMin - (a.plannedMin + a.actualMin)),
    }))
    .sort(
      (a, b) =>
        b.plannedMin + b.actualMin - (a.plannedMin + a.actualMin) ||
        String(a.tagId).localeCompare(String(b.tagId)) ||
        String(a.personId).localeCompare(String(b.personId)),
    );
  return { rows: sorted, total };
}

/**
 * Tasks finished in the range that have logged time: their planned duration
 * against all the time logged on them (not clipped to the range).
 */
export function finishedVariance(
  tasks: readonly ReportTask[],
  logs: readonly ReportLog[],
  from: EpochMin,
  to: EpochMin,
  now: EpochMin,
): Minutes & { count: number } {
  const logged = new Map<Id, number>();
  for (const l of logs)
    logged.set(l.taskId, (logged.get(l.taskId) ?? 0) + Math.max(0, (l.endedAt ?? now) - l.startedAt));
  const out = { count: 0, plannedMin: 0, actualMin: 0 };
  for (const t of tasks) {
    const a = logged.get(t.id);
    if (t.kind === "milestone" || t.doneAt == null || t.doneAt < from || t.doneAt >= to || !a) continue;
    out.count++;
    out.plannedMin += t.durationMin;
    out.actualMin += a;
  }
  return out;
}

// ---------- pivot (rows × people) ----------

const key = (id: Id | null) => id ?? "";

export interface Pivot {
  groupBy: GroupBy;
  /** Row ids: tag ids (tag, tagPerson) or person ids (person). null = untagged / nobody. */
  rows: (Id | null)[];
  /** Person columns (tagPerson only). */
  cols: (Id | null)[];
  cell(row: Id | null, col: Id | null): ReportRow | undefined;
  rowTotal(row: Id | null): Minutes;
  /** Per person, each minute counted once (a two-tag task is not doubled). */
  colTotal(col: Id | null): Minutes;
  total: Minutes;
  /** Largest single cell value, to scale bars. */
  max: number;
}

/** Builds the report pivoted into a table. `order` sorts row and column ids (e.g. by name). */
export function buildPivot(input: ReportInput, order: { tags?: readonly Id[]; people?: readonly Id[] } = {}): Pivot {
  const { groupBy } = input;
  const r = buildReport(input);
  const cells = new Map(r.rows.map((x) => [`${key(x.tagId)}|${key(x.personId)}`, x]));
  const rowId = (x: ReportRow) => (groupBy === "person" ? x.personId : x.tagId);
  const sortBy = (ids: (Id | null)[], wanted?: readonly Id[]) => {
    const pos = new Map(wanted?.map((id, i) => [id, i]));
    return ids.sort((a, b) => (a == null ? 1 : b == null ? -1 : (pos.get(a) ?? 1e9) - (pos.get(b) ?? 1e9)));
  };
  const uniq = (ids: (Id | null)[]) => [...new Set(ids)];
  const rows = sortBy(uniq(r.rows.map(rowId)), groupBy === "person" ? order.people : order.tags);
  const cols = groupBy === "tagPerson" ? sortBy(uniq(r.rows.map((x) => x.personId)), order.people) : [];

  const rowTotals = new Map<string, Minutes>();
  for (const x of r.rows) {
    const k = key(rowId(x));
    const t = rowTotals.get(k) ?? { plannedMin: 0, actualMin: 0 };
    t.plannedMin += x.plannedMin;
    t.actualMin += x.actualMin;
    rowTotals.set(k, t);
  }
  const byPerson =
    groupBy === "tagPerson"
      ? new Map(buildReport({ ...input, groupBy: "person" }).rows.map((x) => [key(x.personId), x]))
      : null;
  const zero = { plannedMin: 0, actualMin: 0 };
  let max = 0;
  for (const x of r.rows) max = Math.max(max, x.plannedMin, x.actualMin);

  return {
    groupBy,
    rows,
    cols,
    cell: (row, col) =>
      groupBy === "tagPerson"
        ? cells.get(`${key(row)}|${key(col)}`)
        : groupBy === "tag"
          ? cells.get(`${key(row)}|`)
          : cells.get(`|${key(row)}`),
    rowTotal: (row) => rowTotals.get(key(row)) ?? zero,
    colTotal: (col) => byPerson?.get(key(col)) ?? zero,
    total: r.total,
    max,
  };
}

// ---------- export ----------

export interface TableOptions {
  measure: Measure;
  /** Display name for a tag / person id (null = untagged / nobody). */
  tagName: (id: Id | null) => string;
  personName: (id: Id | null) => string;
}

/** Text cell: "1h 20m / 45m" for both, else one duration; "—" when empty. */
export function fmtCell(m: Minutes | undefined, measure: Measure): string {
  if (!m || (m.plannedMin === 0 && m.actualMin === 0)) return "—";
  if (measure === "planned") return formatDuration(m.plannedMin);
  if (measure === "actual") return formatDuration(m.actualMin);
  return `${formatDuration(m.plannedMin)} / ${formatDuration(m.actualMin)}`;
}

function rowHeader(p: Pivot) {
  return p.groupBy === "person" ? "Person" : "Tag";
}
const rowName = (p: Pivot, o: TableOptions, id: Id | null) =>
  p.groupBy === "person" ? o.personName(id) : o.tagName(id);

/** Table of minutes for CSV: one column per person and measure. */
export function pivotToCsv(p: Pivot, o: TableOptions): string {
  const ms: (keyof Minutes)[] =
    o.measure === "both" ? ["plannedMin", "actualMin"] : [o.measure === "planned" ? "plannedMin" : "actualMin"];
  const label = (name: string, f: keyof Minutes) => `${name} ${f === "plannedMin" ? "planned" : "actual"} (min)`;
  const header = [rowHeader(p)];
  for (const c of p.cols) for (const f of ms) header.push(label(o.personName(c), f));
  for (const f of ms) header.push(label("Total", f));
  const lines = [header];
  for (const r of p.rows) {
    const line = [rowName(p, o, r)];
    for (const c of p.cols) for (const f of ms) line.push(String(p.cell(r, c)?.[f] ?? 0));
    for (const f of ms) line.push(String(p.rowTotal(r)[f]));
    lines.push(line);
  }
  const foot = ["Total"];
  for (const c of p.cols) for (const f of ms) foot.push(String(p.colTotal(c)[f]));
  for (const f of ms) foot.push(String(p.total[f]));
  lines.push(foot);
  return `${lines.map((l) => l.map(csvField).join(",")).join("\r\n")}\r\n`;
}

const csvField = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** Markdown table with formatted durations, as shown on screen. */
export function pivotToMarkdown(p: Pivot, o: TableOptions): string {
  const header = [rowHeader(p), ...p.cols.map(o.personName), "Total"];
  const lines = [header, header.map((_, i) => (i === 0 ? "---" : "---:"))];
  for (const r of p.rows)
    lines.push([
      rowName(p, o, r),
      ...p.cols.map((c) => fmtCell(p.cell(r, c), o.measure)),
      fmtCell(p.rowTotal(r), o.measure),
    ]);
  lines.push(["**Total**", ...p.cols.map((c) => fmtCell(p.colTotal(c), o.measure)), fmtCell(p.total, o.measure)]);
  const md = (s: string) => s.replace(/\|/g, "\\|");
  return `${lines.map((l) => `| ${l.map(md).join(" | ")} |`).join("\n")}\n`;
}

// ---------- counts and amounts ----------

export interface CountsInput {
  /** Leaf tasks with times (as for the time report), with their planned amounts. */
  tasks: readonly (ReportTask & Pick<Task, "planAmount" | "planUnit">)[];
  /** Entries in the range (tracker entries and amounts recorded on tasks). */
  entries: readonly Entry[];
  from: EpochMin;
  to: EpochMin;
}

export interface Counts {
  /** Tasks (not milestones) starting in the range. */
  planned: number;
  /** Tasks marked done in the range. */
  done: number;
  /** Per tracker: entries and their amounts per unit. */
  trackers: { trackerId: Id; count: number; amounts: Record<string, number> }[];
  /** Planned amounts of the tasks in the range against what was recorded on them, per unit. */
  amounts: { unit: string; planned: number; actual: number }[];
}

export function buildCounts({ tasks, entries, from, to }: CountsInput): Counts {
  const inRange = (t: number | null | undefined) => t != null && t >= from && t < to;
  const real = tasks.filter((t) => t.kind !== "milestone");
  const startsHere = real.filter((t) => !unscheduled(t) && inRange(t.start));
  const byTracker = new Map<Id, { trackerId: Id; count: number; amounts: Record<string, number> }>();
  for (const e of entries) {
    if (!e.trackerId) continue;
    const r = byTracker.get(e.trackerId) ?? { trackerId: e.trackerId, count: 0, amounts: {} };
    r.count++;
    if (e.amount != null) r.amounts[e.unit] = (r.amounts[e.unit] ?? 0) + e.amount;
    byTracker.set(e.trackerId, r);
  }
  const units = new Map<string, { unit: string; planned: number; actual: number }>();
  const unitRow = (u: string) => {
    let r = units.get(u);
    if (!r) {
      r = { unit: u, planned: 0, actual: 0 };
      units.set(u, r);
    }
    return r;
  };
  const planned = new Set<Id>();
  for (const t of startsHere)
    if (t.planAmount != null) {
      unitRow(t.planUnit ?? "").planned += t.planAmount;
      planned.add(t.id);
    }
  for (const e of entries)
    if (e.taskId && planned.has(e.taskId) && e.amount != null) unitRow(e.unit).actual += e.amount;
  return {
    planned: startsHere.length,
    done: real.filter((t) => inRange(t.doneAt)).length,
    trackers: [...byTracker.values()],
    amounts: [...units.values()],
  };
}
