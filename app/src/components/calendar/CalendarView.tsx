// Calendar: Day (optionally split by person) / Week / Month, with the Inbox of
// unscheduled tasks, the shared inspector and, in Day view, the Now banner.
import {
  addLocalDays,
  assigneesOf,
  isUnscheduled,
  localParts,
  monthGrid,
  startOfLocalDay,
  startOfLocalMonth,
  startOfLocalWeek,
} from "@kedo/core";
import { useNavigate } from "@tanstack/react-router";
import { CalendarCheck, CalendarRange, ChevronsLeftRight, Keyboard, MousePointerClick, SquarePlus } from "lucide-react";
import { useEffect, useMemo } from "react";
import { Inspector } from "@/components/gantt/Inspector";
import { NewTaskDialog } from "@/components/gantt/NewTaskDialog";
import { Button } from "@/components/ui/button";
import { DetailsToggle, KeyHints, SidebarToggle } from "@/components/ui/DetailsToggle";
import { Toast } from "@/components/ui/toast";
import { dayOf, daysIn } from "@/lib/days";
import { useTrackerEntries, useTrackers } from "@/lib/entries";
import { fmtDate, fmtDay, fmtDur } from "@/lib/format";
import { useNow } from "@/lib/now";
import { type CalMode, onTaskAction, shownBy, useUi } from "@/lib/store";
import { cn } from "@/lib/utils";
import { useProjectView } from "@/lib/view";
import { Inbox, inboxTasks } from "./Inbox";
import { MonthGrid } from "./MonthGrid";
import { NowBanner } from "./NowBanner";
import { type CalTask, type Column, TimeGrid } from "./TimeGrid";

const MODES: CalMode[] = ["day", "week", "month"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

export function CalendarView({ projectId }: { projectId: string }) {
  const navigate = useNavigate();
  const v = useProjectView(projectId);
  const { isLoading, error, s, people, tags, peopleMap, tagMap, derived, m, logs, update, link, remove } = v;
  const mode = useUi((u) => u.calMode);
  const calDate = useUi((u) => u.calDate);
  const split = useUi((u) => u.splitByPerson);
  const inspectorOpen = useUi((u) => u.inspectorOpen);
  const now = useNow();
  const tz = s?.data.project.timezone ?? "UTC";
  const anchor = calDate ?? now;
  const me = people.find((p) => p.isSelf);

  // Visible range
  const range = useMemo(() => {
    if (mode === "month") {
      const weeks = monthGrid(anchor, tz);
      const from = weeks[0]?.[0] ?? anchor;
      const last = weeks[5]?.[6] ?? anchor;
      return { from, to: addLocalDays(last, 1, tz), weeks };
    }
    const from = mode === "week" ? startOfLocalWeek(anchor, tz) : startOfLocalDay(anchor, tz);
    return { from, to: addLocalDays(from, mode === "week" ? 7 : 1, tz), weeks: [] as number[][] };
  }, [mode, anchor, tz]);

  const hiddenPeople = useUi((u) => u.hiddenPeople);
  const hiddenTags = useUi((u) => u.hiddenTags);
  // Tracker entries in view, without people hidden in the sidebar.
  const trackers = useTrackers().data;
  const trackerMap = useMemo(() => new Map((trackers ?? []).map((t) => [t.id, t])), [trackers]);
  const allEntries = useTrackerEntries(range.from, range.to).data;
  const entries = useMemo(
    () => (allEntries ?? []).filter((e) => !e.personId || !hiddenPeople.includes(e.personId)),
    [allEntries, hiddenPeople],
  );
  const shown = useMemo(() => shownBy(hiddenPeople, hiddenTags), [hiddenPeople, hiddenTags]);
  // Scheduled leaf tasks (not the Inbox) with their times.
  const items = useMemo<CalTask[]>(() => {
    if (!s?.result) return [];
    const out: CalTask[] = [];
    for (const r of s.ordered) {
      const tt = s.result.times.get(r.task.id);
      // A skipped (optional) task won't happen: not on the calendar.
      if (!tt || r.summary || isUnscheduled(r.task) || r.task.skipped) continue;
      out.push({ task: r.task, start: tt.start, end: tt.end, overlap: derived.overlapIds.has(r.task.id) });
    }
    // Routines' days in range (computed or stored): their parts, or the day itself.
    for (const d of daysIn(s, range.from, range.to)) {
      const parents = new Set(d.tasks.map((t) => t.parentId).filter(Boolean));
      for (const t of d.tasks) {
        const tt = d.times.get(t.id);
        if (!tt || parents.has(t.id)) continue;
        out.push({ task: t, start: tt.start, end: tt.end, overlap: false });
      }
    }
    // The sidebar's people filter.
    return out.filter((it) => shown(it.task));
  }, [s, derived, range.from, range.to, shown]);
  const inRange = items.filter((it) => it.start < range.to && Math.max(it.end, it.start + 1) > range.from);

  // Columns: days, or people on one day.
  const columns = useMemo<Column[]>(() => {
    const today = startOfLocalDay(now, tz);
    if (mode === "week") {
      return Array.from({ length: 7 }, (_, i) => {
        const d = addLocalDays(range.from, i, tz);
        const lp = localParts(d, tz);
        return {
          key: String(d),
          dayStart: d,
          dayLen: addLocalDays(d, 1, tz) - d,
          label: `${DOW[lp.weekday]} ${lp.day}`,
          highlight: d === today,
        };
      });
    }
    const d = range.from;
    const dayLen = range.to - d;
    if (!split) return [{ key: "day", dayStart: d, dayLen, label: fmtDay(d, tz), highlight: d === today }];
    const planned = (pid: string | null) =>
      inRange
        .filter((it) => (pid == null ? !assigneesOf(it.task).length : assigneesOf(it.task).includes(pid)))
        .reduce((a, it) => a + Math.max(0, Math.min(it.end, d + dayLen) - Math.max(it.start, d)), 0);
    const cols: Column[] = people
      .filter((p) => !hiddenPeople.includes(p.id))
      .map((p) => ({
        key: p.id,
        dayStart: d,
        dayLen,
        label: p.name,
        sub: fmtDur(planned(p.id)) || "—",
        personId: p.id,
      }));
    if (!hiddenPeople.includes("") && inRange.some((it) => !assigneesOf(it.task).length))
      cols.push({ key: "nobody", dayStart: d, dayLen, label: "Nobody", sub: fmtDur(planned(null)), personId: null });
    return cols;
  }, [mode, range, tz, split, people, inRange, now, hiddenPeople]);

  // ---- navigation ----
  const go = (dir: -1 | 1) => {
    const next =
      mode === "month"
        ? startOfLocalMonth(anchor, tz, dir)
        : addLocalDays(anchor, dir * (mode === "week" ? 7 : 1), tz) + (anchor - startOfLocalDay(anchor, tz));
    useUi.getState().set({ calDate: next });
  };
  const today = () => useUi.getState().set({ calDate: null });
  const openDay = (day: number) => useUi.getState().set({ calMode: "day", calDate: day });

  // The right-click menu: Delete (copy and open are handled by the menu).
  useEffect(() =>
    onTaskAction((action, id) => {
      if (action === "delete") remove(id);
      if (action === "deleteReconnect") void v.removeTasks([id], "reconnect");
      if (action === "deleteKeep") void v.removeTasks([id], "keep");
      if (action === "deletePlain") void v.removeTasks([id], "plain");
      if (action === "show" && s) {
        // Show in Gantt: a routine's day shows on its routine's row.
        const row = s.byId.has(id) ? id : (dayOf(s, id)?.day.routine.id ?? id);
        useUi.getState().set({ selectedId: row, selectedIds: [row], revealId: row });
        void navigate({ to: "/p/$projectId/$view", params: { projectId, view: "gantt" } });
      }
    }),
  );

  // ---- keyboard ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, dialog, [contenteditable]") || e.metaKey || e.ctrlKey) return;
      const ui = useUi.getState();
      let handled = true;
      if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "t") today();
      else if (e.key === "d") ui.set({ calMode: "day" });
      else if (e.key === "w") ui.set({ calMode: "week" });
      else if (e.key === "m") ui.set({ calMode: "month" });
      else if (e.key === "n" || e.key === "N") ui.set({ newTaskOpen: true });
      else if ((e.key === "Delete" || e.key === "Backspace") && ui.selectedId) remove(ui.selectedId);
      else if (e.key === "Escape") ui.select(null);
      else handled = false;
      if (handled) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (isLoading) return <div className="p-6 text-muted">Loading…</div>;
  if (error || !s)
    return <div className="p-6 text-now">Could not load the project: {String((error as Error)?.message ?? "")}</div>;

  const title = (() => {
    const a = localParts(range.from, tz);
    if (mode === "day") return fmtDay(range.from, tz);
    if (mode === "month") {
      const mid = localParts(startOfLocalMonth(anchor, tz), tz);
      return `${MONTHS[mid.month - 1]} ${mid.year}`;
    }
    const b = localParts(addLocalDays(range.from, 6, tz), tz);
    return a.month === b.month
      ? `${a.day} – ${b.day} ${MONTHS[a.month - 1]} ${a.year}`
      : `${fmtDate(range.from, tz)} – ${fmtDate(addLocalDays(range.from, 6, tz), tz)} ${b.year}`;
  })();
  const viewingToday = range.from <= now && now < range.to;

  /** Pins a start (and, from a person's column, the assignee). */
  const moveTo = (id: string, start: number, personId?: string | null, fromPersonId?: string | null) => {
    const patch: Parameters<typeof update>[1] = { mode: "manual", pinnedStart: start };
    if (personId !== undefined) {
      // Dragged to another person's column: that person takes the place of the one it came from.
      const cur = assigneesOf(s?.byId.get(id) ?? {});
      const swapped = fromPersonId ? cur.map((x) => (x === fromPersonId ? personId : x)) : [personId];
      patch.assigneeIds = [...new Set(swapped.filter((x): x is string => !!x))];
    }
    update(id, patch);
    useUi.getState().select(id);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-2">
        <SidebarToggle />
        <Button variant="primary" onClick={() => useUi.getState().set({ newTaskOpen: true })} title="New task (N)">
          + Task
        </Button>
        <div className="mx-1 h-5 w-px bg-line" />
        <fieldset className="flex gap-0.5 rounded-md border border-line p-0.5">
          <legend className="sr-only">Calendar range</legend>
          {MODES.map((x) => (
            <button
              key={x}
              type="button"
              aria-pressed={x === mode}
              onClick={() => useUi.getState().set({ calMode: x })}
              className={cn("rounded px-2 py-0.5", x === mode ? "bg-chip text-ink" : "text-muted")}
            >
              {x === "day" ? "Day" : x === "week" ? "Week" : "Month"}
            </button>
          ))}
        </fieldset>
        <div className="mx-1 h-5 w-px bg-line" />
        <Button size="icon" variant="ghost" aria-label="Previous" title="Previous (←)" onClick={() => go(-1)}>
          ‹
        </Button>
        <h2 className="min-w-44 text-center text-sm font-semibold">{title}</h2>
        <Button size="icon" variant="ghost" aria-label="Next" title="Next (→)" onClick={() => go(1)}>
          ›
        </Button>
        <Button variant="ghost" onClick={today} disabled={calDate == null || viewingToday} title="Today (T)">
          Today
        </Button>
        {/* Order: period, step through time, jump to today, then view options. */}
        {mode === "day" && (
          <label className="ml-1 flex items-center gap-1.5 border-l border-line pl-3 text-muted">
            <input
              type="checkbox"
              checked={split}
              onChange={(e) => useUi.getState().set({ splitByPerson: e.target.checked })}
            />
            Split by person
          </label>
        )}
        <div className="flex-1" />
        <DetailsToggle />
      </div>

      <div className="flex min-h-0 flex-1">
        <Inbox s={s} people={peopleMap} tags={tagMap} me={me} m={m} logs={logs} now={now} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-ground">
          {mode === "day" && viewingToday && (
            <NowBanner s={s} items={inRange} me={me} people={peopleMap} now={now} logs={logs} ensure={v.ensure} />
          )}
          <div className={cn("flex min-h-0 flex-1", mode === "day" && viewingToday && "mt-3")}>
            {mode === "month" ? (
              <MonthGrid
                weeks={range.weeks}
                month={localParts(startOfLocalMonth(anchor, tz), tz).month}
                items={inRange}
                people={peopleMap}
                tz={tz}
                now={now}
                defaultClock={9 * 60}
                onOpenDay={openDay}
                onMoveToDay={(id, day, keepClock) => {
                  const t = s.result?.times.get(id);
                  const clock = keepClock && t ? t.start - startOfLocalDay(t.start, tz) : 9 * 60;
                  moveTo(id, day + clock);
                }}
              />
            ) : (
              <TimeGrid
                columns={columns}
                items={inRange}
                logs={s.data.logs}
                entries={entries}
                trackers={trackerMap}
                people={peopleMap}
                tz={tz}
                now={now}
                hourPx={mode === "day" ? 56 : 44}
                rangeKey={`${mode}:${range.from}:${split}`}
                onMove={moveTo}
                onResize={(id, d) => update(id, { durationMin: d })}
                onCreateAt={(at, personId) =>
                  useUi.getState().set({ newTaskOpen: true, newTaskPreset: { at, assigneeId: personId ?? null } })
                }
              />
            )}
          </div>
        </div>
        {inspectorOpen && (
          <Inspector
            s={s}
            people={people}
            tags={tags}
            m={m}
            logs={logs}
            onLink={link}
            onDelete={remove}
            onUpdate={update}
            ensure={v.ensure}
          />
        )}
      </div>

      <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line bg-panel px-4 text-[11px] whitespace-nowrap text-muted">
        <span>{inRange.length} scheduled in view</span>
        <span>{inboxTasks(s).length} in the Inbox</span>
        <KeyHints
          keys={[
            ["← →", ChevronsLeftRight, "the previous or next day, week or month"],
            ["T", CalendarCheck, "back to today"],
            ["D W M", CalendarRange, "show a day, a week or a month"],
            ["N", SquarePlus, "a new task, with the form or as text"],
            ["double-click", MousePointerClick, "add a task at that time"],
            ["?", Keyboard, "all the keyboard shortcuts"],
          ]}
        />
      </footer>

      <NewTaskDialog s={s} people={people} tags={tags} m={m} />
      <Toast />
    </div>
  );
}
