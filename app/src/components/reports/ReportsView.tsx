// Reports: planned vs actual time by tag, person or tag × person over a range,
// for this project or all projects. Pivot table, side-by-side bars, drill-down,
// CSV / Markdown export.
import {
  addLocalDays,
  assigneesOf,
  buildCounts,
  buildPivot,
  type Counts,
  type Dependency,
  daysOverlapping,
  finishedVariance,
  formatAmounts,
  type GroupBy,
  type Id,
  type Measure,
  type Minutes,
  type Pivot,
  parseLocal,
  partition,
  pivotToCsv,
  pivotToMarkdown,
  type ReportTask,
  startOfLocalDay,
  startOfLocalMonth,
  startOfLocalWeek,
  type Task,
  type TimeLog,
  type Tracker,
} from "@kedo/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { SidebarToggle } from "@/components/ui/DetailsToggle";
import { Toast } from "@/components/ui/toast";
import { useEntriesIn, useTrackers } from "@/lib/entries";
import { fmtDate, fmtDur } from "@/lib/format";
import { kedo, useProjects } from "@/lib/kedo";
import { useNow } from "@/lib/now";
import { saveText } from "@/lib/save";
import { type ReportRange, shownBy, toast, useUi } from "@/lib/store";
import { cn } from "@/lib/utils";
import { useProjectView } from "@/lib/view";

const RANGES: { id: ReportRange; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "custom", label: "Custom" },
];
const GROUPS: { id: GroupBy; label: string }[] = [
  { id: "tag", label: "Tag" },
  { id: "person", label: "Person" },
  { id: "tagPerson", label: "Tag × Person" },
];
const MEASURES: { id: Measure; label: string }[] = [
  { id: "planned", label: "Planned" },
  { id: "actual", label: "Actual" },
  { id: "both", label: "Both" },
];
const GREY = "var(--color-faint)";

type ReportTaskX = ReportTask & { name: string; projectId: Id };

/** Selected cell for drill-down. col undefined = the row total. */
type CellPick = { row: Id | null; col?: Id | null };

export function ReportsView({ projectId }: { projectId: string }) {
  const v = useProjectView(projectId);
  const { s, people, tags, isLoading, error } = v;
  const ui = useUi();
  const now = useNow();
  const navigate = useNavigate();
  const { data: projects = [] } = useProjects();
  const all = useQuery({ queryKey: ["reportAll"], queryFn: () => kedo.loadAll(), enabled: ui.reportAll });
  const [pick, setPick] = useState<CellPick | null>(null);
  const tz = s?.data.project.timezone ?? "UTC";

  // ---- range ----
  const anchor = ui.reportDate ?? now;
  const range = useMemo(() => {
    const day = startOfLocalDay(anchor, tz);
    if (ui.reportRange === "today") return { from: day, to: addLocalDays(day, 1, tz), days: 1 };
    if (ui.reportRange === "week") {
      const from = startOfLocalWeek(anchor, tz);
      return { from, to: addLocalDays(from, 7, tz), days: 7 };
    }
    if (ui.reportRange === "month") {
      const from = startOfLocalMonth(anchor, tz);
      return { from, to: startOfLocalMonth(anchor, tz, 1), days: 0 };
    }
    const last = Math.max(day, startOfLocalDay(ui.reportUntil ?? day, tz));
    const to = addLocalDays(last, 1, tz);
    return { from: day, to, days: Math.round((to - day) / 1440) };
  }, [anchor, tz, ui.reportRange, ui.reportUntil]);

  const go = (dir: -1 | 1) => {
    if (ui.reportRange === "month") return ui.set({ reportDate: startOfLocalMonth(anchor, tz, dir) });
    const next = addLocalDays(range.from, dir * range.days, tz);
    if (ui.reportRange === "custom")
      ui.set({ reportDate: next, reportUntil: addLocalDays(range.to, dir * range.days - 1, tz) });
    else ui.set({ reportDate: next });
  };

  // ---- data: leaf tasks with times, and logs ----
  const source = useMemo(() => {
    if (!s) return null;
    // Plan tasks without subtasks (with their computed or cached times) plus the
    // routines' days in the range: their parts, or the day itself.
    const leaves = (
      tasks: readonly Task[],
      deps: Dependency[],
      times: Map<string, { start: number; end: number }> | null,
      zone: string,
    ) => {
      const p = partition(tasks);
      const parents = new Set(p.plan.map((t) => t.parentId).filter(Boolean));
      const plan: ReportTaskX[] = p.plan
        .filter((t) => !parents.has(t.id))
        .map((t) => ({ ...t, start: times?.get(t.id)?.start ?? t.start, end: times?.get(t.id)?.end ?? t.end }));
      const days: ReportTaskX[] = daysOverlapping(tasks, deps, range.from, range.to, zone).flatMap((d) => {
        const ps = new Set(d.tasks.map((t) => t.parentId).filter(Boolean));
        return d.tasks
          .filter((t) => !ps.has(t.id))
          .map((t) => ({ ...t, start: d.times.get(t.id)?.start ?? null, end: d.times.get(t.id)?.end ?? null }));
      });
      return [...plan, ...days];
    };
    const engine = new Map([...(s.result?.times ?? new Map())].map(([id, t]) => [id, { start: t.start, end: t.end }]));
    const here = leaves(s.data.tasks, s.data.deps, engine, tz);
    if (!ui.reportAll || !all.data) return { tasks: here, logs: s.data.logs };
    // Other projects use the start/end cached by their last schedule.
    const others = all.data.projects
      .filter((pr) => pr.id !== projectId)
      .flatMap((pr) =>
        leaves(
          all.data.tasks.filter((t: Task) => t.projectId === pr.id),
          all.data.deps.filter((d) => d.projectId === pr.id),
          null,
          pr.timezone,
        ),
      );
    const otherLogs = all.data.logs.filter((l: TimeLog) => !s.byId.has(l.taskId));
    return { tasks: [...here, ...others], logs: [...s.data.logs, ...otherLogs] };
  }, [s, ui.reportAll, all.data, projectId, range.from, range.to, tz]);

  const order = useMemo(
    () => ({
      tags: [...tags].sort((a, b) => a.name.localeCompare(b.name)).map((t) => t.id),
      people: people.map((p) => p.id),
    }),
    [tags, people],
  );
  // The sidebar's filters: hidden people's and hidden tags' time leaves the report.
  const hiddenPeople = useUi((u) => u.hiddenPeople);
  const hiddenTags = useUi((u) => u.hiddenTags);
  const filtered = useMemo(() => {
    if (!source || (!hiddenPeople.length && !hiddenTags.length)) return source;
    const off = new Set(hiddenPeople);
    const shown = shownBy(hiddenPeople, hiddenTags);
    const tasks = source.tasks.filter(shown).map((t) => {
      const ids = assigneesOf(t).filter((id) => !off.has(id));
      return { ...t, assigneeIds: ids, assigneeId: ids[0] ?? null };
    });
    // Logged time goes with its task when a tag hides it.
    const hiddenByTag = new Set(
      hiddenTags.length ? source.tasks.filter((t) => !shownBy([], hiddenTags)(t)).map((t) => t.id) : [],
    );
    return {
      tasks,
      logs: source.logs.filter((l) => !off.has(l.personId ?? "") && !hiddenByTag.has(l.taskId)),
    };
  }, [source, hiddenPeople, hiddenTags]);
  const pivot = useMemo(
    () => filtered && buildPivot({ ...filtered, from: range.from, to: range.to, groupBy: ui.reportGroup, now }, order),
    [filtered, range, ui.reportGroup, now, order],
  );
  // Counts and amounts: tasks, routine days, tracker entries, planned amounts.
  const allEntries = useEntriesIn(range.from, range.to).data;
  const trackerList = useTrackers().data;
  const counts = useMemo(() => {
    if (!filtered || !s) return null;
    const off = new Set(hiddenPeople);
    const taskIds = new Set(filtered.tasks.map((t) => t.id));
    const entries = (allEntries ?? []).filter(
      (e) => !off.has(e.personId ?? "") && (e.taskId ? taskIds.has(e.taskId) : !!e.trackerId),
    );
    const routineDays = daysOverlapping(s.data.tasks, s.data.deps, range.from, range.to, tz).filter(
      // Counted on the day it starts (a night routine isn't counted twice).
      (d) => (d.times.get(d.root.id)?.start ?? range.from) >= range.from,
    ).length;
    return { ...buildCounts({ tasks: filtered.tasks, entries, from: range.from, to: range.to }), routineDays };
  }, [filtered, allEntries, hiddenPeople, s, range, tz]);
  const variance = useMemo(
    () => filtered && finishedVariance(filtered.tasks, filtered.logs, range.from, range.to, now),
    [filtered, range, now],
  );

  const tagById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  const personById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const names = {
    tagName: (id: Id | null) => (id ? `#${tagById.get(id)?.name ?? "?"}` : "(untagged)"),
    personName: (id: Id | null) => (id ? (personById.get(id)?.name ?? "?") : "Nobody"),
  };
  const rowName = (id: Id | null) => (ui.reportGroup === "person" ? names.personName(id) : names.tagName(id));
  const rowColor = (id: Id | null) =>
    ui.reportGroup === "person"
      ? (id && personById.get(id)?.color) || GREY
      : (id && tagById.get(id)?.color) || "var(--color-accent)";

  // Clear the drill-down when what it points at changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on these inputs only
  useEffect(() => setPick(null), [ui.reportGroup, ui.reportAll, range.from, range.to]);

  // ---- keyboard ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, dialog, [contenteditable]") || e.metaKey || e.ctrlKey) return;
      if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "t") ui.set({ reportDate: null, reportUntil: null });
      else if (e.key === "Escape") setPick(null);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (isLoading) return <div className="p-6 text-muted">Loading…</div>;
  if (error || !s || !pivot || !source || !variance)
    return <div className="p-6 text-now">Could not load the project: {String((error as Error)?.message ?? "")}</div>;

  const opts = { ...names, measure: ui.reportMeasure };
  const label =
    ui.reportRange === "today"
      ? fmtDate(range.from, tz)
      : `${fmtDate(range.from, tz)} – ${fmtDate(addLocalDays(range.to, -1, tz), tz)}`;
  const fileStem = `kedo-report-${new Date(range.from * 60000).toISOString().slice(0, 10)}`;

  const exportCsv = () => void saveText(`${fileStem}.csv`, pivotToCsv(pivot, opts), "text/csv");
  const copyMd = async () => {
    try {
      await navigator.clipboard.writeText(`**${label}**\n\n${pivotToMarkdown(pivot, opts)}`);
      toast("Copied the table as Markdown.");
    } catch {
      toast("Couldn't copy to the clipboard.");
    }
  };

  const taskInfo = new Map(source.tasks.map((t) => [t.id, t as ReportTaskX]));
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const openTask = (t: ReportTaskX) => {
    useUi.getState().select(t.id);
    void navigate({ to: "/p/$projectId/$view", params: { projectId: t.projectId, view: "gantt" } });
  };

  const diff = variance.actualMin - variance.plannedMin;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-panel px-3 py-2">
        <SidebarToggle />
        <Segment legend="Range" items={RANGES} value={ui.reportRange} onChange={(id) => ui.set({ reportRange: id })} />
        <div className="flex items-center gap-1">
          <Button size="icon" variant="ghost" onClick={() => go(-1)} title="Previous (←)" aria-label="Previous">
            ‹
          </Button>
          {ui.reportRange === "custom" ? (
            <CustomRange
              from={range.from}
              last={addLocalDays(range.to, -1, tz)}
              tz={tz}
              onChange={(from, last) => ui.set({ reportDate: from, reportUntil: last })}
            />
          ) : (
            <span className="min-w-32 text-center font-semibold" data-testid="report-range">
              {label}
            </span>
          )}
          <Button size="icon" variant="ghost" onClick={() => go(1)} title="Next (→)" aria-label="Next">
            ›
          </Button>
          <Button size="sm" onClick={() => ui.set({ reportDate: null, reportUntil: null })} title="Back to today (T)">
            Today
          </Button>
        </div>
        <Segment
          legend="Group by"
          items={GROUPS}
          value={ui.reportGroup}
          onChange={(id) => ui.set({ reportGroup: id })}
        />
        <Segment
          legend="Measure"
          items={MEASURES}
          value={ui.reportMeasure}
          onChange={(id) => ui.set({ reportMeasure: id })}
        />
        <Segment
          legend="Projects"
          items={[
            { id: "this", label: "This project" },
            { id: "all", label: "All projects" },
          ]}
          value={ui.reportAll ? "all" : "this"}
          onChange={(id) => ui.set({ reportAll: id === "all" })}
        />
        <div className="flex-1" />
        <Button size="sm" onClick={exportCsv}>
          Export CSV
        </Button>
        <Button size="sm" onClick={copyMd}>
          Copy as Markdown
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-4">
        <div className="mb-4 grid max-w-3xl grid-cols-3 gap-3">
          <Kpi label="Planned" value={fmtDur(pivot.total.plannedMin)} />
          <Kpi label="Actual (logged)" value={fmtDur(pivot.total.actualMin)} />
          <Kpi
            label="Actual vs planned, finished tasks"
            value={variance.count ? `${diff > 0 ? "+" : diff < 0 ? "−" : "±"}${fmtDur(Math.abs(diff))}` : "—"}
            sub={variance.count ? `${variance.count} task(s) done with logged time` : "No finished tasks with logs"}
            tone={variance.count && diff > 0 ? "warn" : undefined}
          />
        </div>

        {counts && <CountsSection counts={counts} trackers={trackerList ?? []} />}

        {ui.reportAll && all.isLoading && <div className="mb-2 text-muted">Loading all projects…</div>}

        {pivot.rows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-panel p-8 text-center text-muted">
            Nothing planned or logged in this range.
          </div>
        ) : (
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-3">
              <Table pivot={pivot} opts={opts} rowName={rowName} pick={pick} onPick={setPick} />
              <p className="text-xs text-muted">
                {ui.reportMeasure === "both" ? "Cells show planned / actual. " : ""}Click a cell to list the tasks
                behind it.
                {ui.reportGroup !== "person" && " A task with two tags counts in both rows, once in the totals."}
              </p>
              {pick && (
                <DrillDown
                  title={`${rowName(pick.row)}${pick.col !== undefined ? ` · ${names.personName(pick.col)}` : ""}`}
                  items={drillItems(pivot, pick)}
                  info={taskInfo}
                  projectName={ui.reportAll ? projectName : null}
                  onOpen={openTask}
                  onClose={() => setPick(null)}
                />
              )}
            </div>
            <Bars
              pivot={pivot}
              measure={ui.reportMeasure}
              rowName={rowName}
              rowColor={rowColor}
              personName={names.personName}
              personColor={(id) => (id && personById.get(id)?.color) || GREY}
            />
          </div>
        )}
      </div>
      <Toast />
    </div>
  );
}

// ---------- pieces ----------

/** Counts and amounts in the range. */
function CountsSection({ counts, trackers }: { counts: Counts & { routineDays: number }; trackers: Tracker[] }) {
  const name = new Map(trackers.map((t) => [t.id, t]));
  const items: { label: string; value: string }[] = [
    { label: "Tasks planned", value: String(counts.planned) },
    { label: "Tasks done", value: String(counts.done) },
  ];
  if (counts.routineDays) items.push({ label: "Routine days", value: String(counts.routineDays) });
  for (const t of trackers) {
    const r = counts.trackers.find((x) => x.trackerId === t.id);
    const amt = r && Object.keys(r.amounts).length ? ` · ${formatAmounts(r.amounts)}` : "";
    items.push({ label: `${t.icon} ${t.name}`.trim(), value: `${r?.count ?? 0}${amt}` });
  }
  for (const r of counts.trackers)
    if (!name.has(r.trackerId)) items.push({ label: "Other entries", value: String(r.count) });
  for (const a of counts.amounts)
    items.push({
      label: `Planned amounts${a.unit ? ` (${a.unit})` : ""}`,
      value: `${Math.round(a.actual * 100) / 100} / ${Math.round(a.planned * 100) / 100}`,
    });
  return (
    <section aria-label="Counts and amounts" className="mb-4 max-w-3xl">
      <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">Counts and amounts</div>
      <dl className="flex flex-wrap gap-2">
        {items.map((it) => (
          <div key={it.label} className="rounded-lg border border-line bg-panel px-3 py-1.5">
            <dt className="text-xs text-muted">{it.label}</dt>
            <dd className="font-semibold tabular-nums">{it.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Segment<T extends string>(p: {
  legend: string;
  items: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <fieldset className="flex items-center gap-1.5">
      <legend className="float-left mr-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">
        {p.legend}
      </legend>
      <div className="flex gap-0.5 rounded-md border border-line p-0.5">
        {p.items.map((it) => (
          <button
            key={it.id}
            type="button"
            aria-pressed={it.id === p.value}
            onClick={() => p.onChange(it.id)}
            className={cn("rounded px-2 py-0.5", it.id === p.value ? "bg-chip text-ink" : "text-muted hover:text-ink")}
          >
            {it.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function CustomRange(p: { from: number; last: number; tz: string; onChange: (from: number, last: number) => void }) {
  const iso = (t: number) => new Date(t * 60000).toLocaleDateString("sv-SE", { timeZone: p.tz });
  const read = (v: string) => parseLocal(v, p.tz);
  return (
    <span className="flex items-center gap-1">
      <input
        type="date"
        aria-label="From"
        value={iso(p.from)}
        onChange={(e) => {
          const t = read(e.target.value);
          if (t != null) p.onChange(t, Math.max(t, p.last));
        }}
        className="h-7 rounded border border-line px-1.5"
      />
      –
      <input
        type="date"
        aria-label="To"
        value={iso(p.last)}
        onChange={(e) => {
          const t = read(e.target.value);
          if (t != null) p.onChange(Math.min(p.from, t), t);
        }}
        className="h-7 rounded border border-line px-1.5"
      />
    </span>
  );
}

function Kpi(p: { label: string; value: string; sub?: string; tone?: "warn" }) {
  return (
    <section aria-label={p.label} className="rounded-lg border border-line bg-panel px-3 py-2">
      <div className="text-xs text-muted">{p.label}</div>
      <div className={cn("text-lg font-semibold tabular-nums", p.tone === "warn" && "text-warn-fg")}>{p.value}</div>
      {p.sub && <div className="text-[11px] text-muted">{p.sub}</div>}
    </section>
  );
}

const cellText = (m: Minutes | undefined, measure: Measure) => {
  if (!m || (m.plannedMin === 0 && m.actualMin === 0)) return "—";
  if (measure === "planned") return fmtDur(m.plannedMin);
  if (measure === "actual") return fmtDur(m.actualMin);
  return `${fmtDur(m.plannedMin)} / ${fmtDur(m.actualMin)}`;
};

function Table(p: {
  pivot: Pivot;
  opts: { measure: Measure; personName: (id: Id | null) => string };
  rowName: (id: Id | null) => string;
  pick: CellPick | null;
  onPick: (p: CellPick) => void;
}) {
  const { pivot, opts } = p;
  const isPicked = (row: Id | null, col?: Id | null) => p.pick?.row === row && p.pick.col === col;
  const cellBtn = (row: Id | null, col: Id | null | undefined, m: Minutes | undefined, bold = false) => {
    const text = cellText(m, opts.measure);
    return (
      <td className={cn("border-t border-line-soft px-1 py-0.5 text-right tabular-nums", bold && "font-semibold")}>
        {text === "—" ? (
          <span className="px-2 text-muted">—</span>
        ) : (
          <button
            type="button"
            onClick={() => p.onPick({ row, col })}
            className={cn("rounded px-2 py-1 hover:bg-chip", isPicked(row, col) && "bg-accent-soft text-ink")}
          >
            {text}
          </button>
        )}
      </td>
    );
  };
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-panel">
      <table className="w-full border-collapse" aria-label="Report">
        <thead>
          <tr className="text-xs text-muted">
            <th className="px-3 py-2 text-left font-semibold">{pivot.groupBy === "person" ? "Person" : "Tag"}</th>
            {pivot.cols.map((c) => (
              <th key={c ?? "-"} className="px-3 py-2 text-right font-semibold">
                {opts.personName(c)}
              </th>
            ))}
            <th className="px-3 py-2 text-right font-semibold">Total</th>
          </tr>
        </thead>
        <tbody>
          {pivot.rows.map((r) => (
            <tr key={r ?? "-"}>
              <th scope="row" className="border-t border-line-soft px-3 py-1 text-left font-medium">
                {p.rowName(r)}
              </th>
              {pivot.cols.map((c) => (
                <Fragment key={c ?? "-"}>{cellBtn(r, c, pivot.cell(r, c))}</Fragment>
              ))}
              {cellBtn(r, undefined, pivot.groupBy === "tagPerson" ? pivot.rowTotal(r) : pivot.cell(r, null), true)}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <th scope="row" className="border-t border-line px-3 py-2 text-left">
              Total
            </th>
            {pivot.cols.map((c) => (
              <td key={c ?? "-"} className="border-t border-line px-3 py-2 text-right tabular-nums">
                {cellText(pivot.colTotal(c), opts.measure)}
              </td>
            ))}
            <td className="border-t border-line px-3 py-2 text-right tabular-nums">
              {cellText(pivot.total, opts.measure)}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** Tasks behind a cell (or a row total), minutes summed per task. */
function drillItems(pivot: Pivot, pick: CellPick) {
  const cells =
    pick.col !== undefined
      ? [pivot.cell(pick.row, pick.col)]
      : pivot.groupBy === "tagPerson"
        ? pivot.cols.map((c) => pivot.cell(pick.row, c))
        : [pivot.cell(pick.row, null)];
  const out = new Map<Id, { id: Id } & Minutes>();
  for (const c of cells)
    for (const t of c?.tasks ?? []) {
      const x = out.get(t.id) ?? { id: t.id, plannedMin: 0, actualMin: 0 };
      x.plannedMin += t.plannedMin;
      x.actualMin += t.actualMin;
      out.set(t.id, x);
    }
  return [...out.values()].sort((a, b) => b.plannedMin + b.actualMin - (a.plannedMin + a.actualMin));
}

function DrillDown(p: {
  title: string;
  items: ({ id: Id } & Minutes)[];
  info: Map<Id, ReportTaskX>;
  projectName: Map<Id, string> | null;
  onOpen: (t: ReportTaskX) => void;
  onClose: () => void;
}) {
  return (
    <section aria-label="Tasks in this cell" className="rounded-lg border border-line bg-panel">
      <div className="flex items-center border-b border-line-soft px-3 py-2">
        <span className="font-semibold">{p.title}</span>
        <span className="ml-2 text-muted">{p.items.length} task(s)</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={p.onClose} aria-label="Close">
          ✕
        </Button>
      </div>
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-xs text-muted">
            <th className="px-3 py-1.5 text-left font-semibold">Task</th>
            {p.projectName && <th className="px-3 py-1.5 text-left font-semibold">Project</th>}
            <th className="px-3 py-1.5 text-right font-semibold">Planned</th>
            <th className="px-3 py-1.5 text-right font-semibold">Actual</th>
          </tr>
        </thead>
        <tbody>
          {p.items.map((it) => {
            const t = p.info.get(it.id);
            return (
              <tr key={it.id} className="border-t border-line-soft">
                <td className="px-3 py-1">
                  {t ? (
                    <button
                      type="button"
                      className={cn("text-left hover:text-accent", t.doneAt != null && "text-muted line-through")}
                      onClick={() => p.onOpen(t)}
                      title="Open in the Gantt"
                    >
                      {t.name}
                    </button>
                  ) : (
                    "?"
                  )}
                </td>
                {p.projectName && <td className="px-3 py-1 text-muted">{t && p.projectName.get(t.projectId)}</td>}
                <td className="px-3 py-1 text-right tabular-nums">{it.plannedMin ? fmtDur(it.plannedMin) : "—"}</td>
                <td className="px-3 py-1 text-right tabular-nums">{it.actualMin ? fmtDur(it.actualMin) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** Side-by-side bars: per row, one bar per person starting at zero; actual as a thin bar under planned. */
function Bars(p: {
  pivot: Pivot;
  measure: Measure;
  rowName: (id: Id | null) => string;
  rowColor: (id: Id | null) => string;
  personName: (id: Id | null) => string;
  personColor: (id: Id | null) => string;
}) {
  const { pivot, measure } = p;
  const max = Math.max(1, pivot.max);
  const pct = (m: number) => `${((m / max) * 100).toFixed(2)}%`;
  const showP = measure !== "actual";
  const showA = measure !== "planned";
  const series = (row: Id | null) =>
    pivot.groupBy === "tagPerson"
      ? pivot.cols.map((c) => ({
          key: c ?? "-",
          name: p.personName(c),
          color: p.personColor(c),
          m: pivot.cell(row, c),
        }))
      : [{ key: "all", name: "", color: p.rowColor(row), m: pivot.cell(row, null) }];
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-panel p-3" data-testid="report-bars">
      <div className="flex flex-wrap gap-3 text-xs text-muted">
        {pivot.groupBy === "tagPerson" &&
          showP &&
          pivot.cols.map((c) => (
            <span key={c ?? "-"} className="flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-[2px]" style={{ background: p.personColor(c) }} />
              {p.personName(c)} {measure === "both" ? "planned" : ""}
            </span>
          ))}
        {measure === "both" && (
          <span className="flex items-center gap-1">
            <span className="h-[3px] w-3 rounded bg-ink" /> Actual
          </span>
        )}
      </div>
      {pivot.rows.map((r) => {
        const tot = pivot.groupBy === "tagPerson" ? pivot.rowTotal(r) : pivot.cell(r, null);
        return (
          <div key={r ?? "-"} className="flex flex-col gap-1">
            <div className="flex justify-between text-xs">
              <span className="font-medium">{p.rowName(r)}</span>
              <span className="text-muted tabular-nums">{cellText(tot, measure)}</span>
            </div>
            {series(r).map((sr) => (
              <div key={sr.key} className="flex items-center gap-2">
                {pivot.groupBy === "tagPerson" && (
                  <span className="w-12 shrink-0 truncate text-[11px] text-muted">{sr.name}</span>
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  {showP && (
                    <div
                      className="h-2.5 rounded-[2px]"
                      style={{
                        width: pct(sr.m?.plannedMin ?? 0),
                        minWidth: sr.m?.plannedMin ? 2 : 0,
                        background: sr.color,
                      }}
                    />
                  )}
                  {showA && (
                    <div
                      className={cn("rounded-[2px]", showP ? "h-[3px] bg-ink" : "h-2.5")}
                      style={{
                        width: pct(sr.m?.actualMin ?? 0),
                        minWidth: sr.m?.actualMin ? 2 : 0,
                        ...(showP ? {} : { background: sr.color }),
                      }}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
