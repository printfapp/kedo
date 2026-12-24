import type { ProjectData } from "@kedo/client";
import { insertIntoLink, shiftProject } from "@kedo/core";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  CalendarRange,
  Hand,
  Keyboard,
  Link,
  ListIndentDecrease,
  ListIndentIncrease,
  MoveHorizontal,
  Pencil,
  Plus,
  SquarePlus,
  Trash2,
  ZoomIn,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DetailsToggle, KeyHints, SidebarToggle } from "@/components/ui/DetailsToggle";
import { Toast } from "@/components/ui/toast";
import { askChoice } from "@/lib/choice";
import { fmtDur, fmtWhen } from "@/lib/format";
import { kedo } from "@/lib/kedo";
import { useNow } from "@/lib/now";
import {
  indentPatch,
  moveBeforePatch,
  movePatch,
  outdentPatch,
  reparentManyPatches,
  sortAfter,
  sortAtEnd,
} from "@/lib/ops";
import { projectKey } from "@/lib/project";
import { rightHeld, rightUsed } from "@/lib/rightButton";
import { isCollapsed, onTaskAction, selection, toast, useUi } from "@/lib/store";
import { FITS, type Fit } from "@/lib/timescale";
import { cn } from "@/lib/utils";
import { useProjectView } from "@/lib/view";
import { type ChartControls, GanttChart } from "./GanttChart";
import { Inspector } from "./Inspector";
import { NewTaskDialog } from "./NewTaskDialog";
import { ProjectStart } from "./ProjectStart";
import { ROW_H, TaskGrid } from "./TaskGrid";

export function GanttView({ projectId }: { projectId: string }) {
  const v = useProjectView(projectId);
  const navigate = useNavigate();
  const {
    isLoading,
    error,
    s,
    people,
    tags,
    peopleMap,
    tagMap,
    derived,
    m,
    logs,
    update,
    link,
    setPreds,
    reparent,
    reparentMany,
    duplicate,
    remove,
    removeTasks,
  } = v;
  const fit = useUi((u) => u.ganttFit);
  const chart = useRef<ChartControls>(null);
  const [title, setTitle] = useState("");
  // After zooming by hand: the period closest to what's shown.
  const [near, setNear] = useState<Fit | null>(null);
  const showCritical = useUi((u) => u.showCritical);
  const showActuals = useUi((u) => u.showActuals);
  const inspectorOpen = useUi((u) => u.inspectorOpen);
  const qc = useQueryClient();
  // The tasks as of now, including edits not yet drawn (quick Outdent then Indent).
  const latest = () => qc.getQueryData<ProjectData>(projectKey(projectId))?.tasks ?? s?.data.tasks ?? [];
  const now = useNow();

  // Grid and chart scroll together vertically.
  const gridScroll = useRef<HTMLDivElement>(null);
  const chartScroll = useRef<HTMLDivElement>(null);
  const syncing = useRef(false);
  const sync = (from: "grid" | "chart") => {
    if (syncing.current) return;
    const a = from === "grid" ? gridScroll.current : chartScroll.current;
    const b = from === "grid" ? chartScroll.current : gridScroll.current;
    if (!a || !b || a.scrollTop === b.scrollTop) return;
    syncing.current = true;
    b.scrollTop = a.scrollTop;
    requestAnimationFrame(() => {
      syncing.current = false;
    });
  };

  // The wheel scrolls the list and the timeline together, in the same frame. Left to
  // the browser, one pane scrolled smoothly and the other followed a frame later.
  useEffect(() => {
    const grid = gridScroll.current;
    const timeline = chartScroll.current;
    if (!grid || !timeline) return;
    const onWheel = (e: WheelEvent) => {
      // Zoom, Shift / right-button (through time) are the timeline's own.
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      // Over the list too: Shift moves the timeline through time; the right button held zooms.
      if (e.shiftKey || rightHeld(e)) {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 16 : 1;
        const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit;
        if (rightHeld(e)) {
          rightUsed();
          chart.current?.zoom(Math.exp(-d * 0.004));
        } else timeline.scrollLeft += d;
        return;
      }
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? ROW_H : e.deltaMode === 2 ? timeline.clientHeight : 1;
      timeline.scrollTop += e.deltaY * unit;
      grid.scrollTop = timeline.scrollTop;
    };
    grid.addEventListener("wheel", onWheel, { passive: false });
    timeline.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      grid.removeEventListener("wheel", onWheel);
      timeline.removeEventListener("wheel", onWheel);
    };
  });

  const addBelow = async () => {
    if (!s) return;
    const sel = useUi.getState().selectedId;
    const place =
      sel && s.byId.has(sel) ? sortAfter(s.data.tasks, sel) : { parentId: null, sort: sortAtEnd(s.data.tasks, null) };
    // The person the New task form last used (nobody included); Me the first time.
    const last = useUi.getState().newTaskWho;
    const me = people.find((p) => p.isSelf)?.id;
    const who = last === null ? (me ? [me] : []) : last.split(",").filter((id) => people.some((p) => p.id === id));
    const task = await m.create.mutateAsync({
      name: "New task",
      durationMin: useUi.getState().newTaskDur,
      assigneeIds: who,
      ...place,
    });
    useUi.getState().set({ selectedId: task.id, selectedIds: [task.id], editingId: task.id, newRowId: task.id });
    return task;
  };

  /**
   * Shift+A: a new task after the selected one, linked. When the selected task
   * leads into exactly one next task (A → B), the new one goes in between
   * (A → new → B, B's lag staying in front of B); with several, it only follows A.
   */
  const addLinked = async () => {
    if (!s) return;
    const sel = useUi.getState().selectedId;
    if (!sel || !s.byId.has(sel)) return void addBelow();
    const outs = s.data.deps.filter((d) => d.predId === sel);
    const task = await addBelow();
    if (!task) return;
    if (outs.length === 1 && outs[0]) {
      m.removeDep.mutate(outs[0].id);
      for (const l of insertIntoLink(outs[0], task.id)) m.createDep.mutate(l);
    } else {
      link(sel, task.id);
      if (outs.length > 1)
        toast(`“${s.byId.get(sel)?.name}” leads into ${outs.length} tasks: the new one only follows it.`);
    }
  };

  /**
   * Dragging a row by its grip. Dropped between two linked tasks (A above, B
   * below, A → B), it can go into the chain: A → it → B; asked unless a choice is remembered (Settings › Editing).
   */
  const moveInto = async (id: string, beforeId: string | null) => {
    if (!s) return;
    const patch = moveBeforePatch(s.data.tasks, id, beforeId);
    if (!patch) return;
    const order = s.rows.map((r) => r.task.id).filter((x) => x !== id);
    const at = beforeId ? order.indexOf(beforeId) : order.length;
    const above = order[at - 1];
    const below = beforeId ?? undefined;
    const link = above && below ? s.data.deps.find((d) => d.predId === above && d.succId === below) : undefined;
    reparent(id, patch);
    if (!link || link.predId === id || link.succId === id) return;
    let how = useUi.getState().chainOnDrop;
    if (how === "ask") {
      const name = (x: string) => s.byId.get(x)?.name ?? "?";
      const a = await askChoice({
        title: `Insert into the chain ${name(link.predId)} → ${name(link.succId)}?`,
        options: [
          {
            id: "insert",
            label: "Insert and link",
            hint: `${name(link.predId)} → ${name(id)} → ${name(link.succId)}; the wait before ${name(link.succId)} stays.`,
          },
          { id: "move", label: "Just move", hint: "Only its place in the list changes." },
        ],
        settingsHint: "You can change this later in Settings › Editing.",
      });
      if (!a) return;
      how = a.id;
      if (a.remember) useUi.getState().set({ chainOnDrop: a.id });
    }
    if (how !== "insert") return;
    m.removeDep.mutate(link.id);
    for (const l of insertIntoLink(link, id))
      if (!s.data.deps.some((d) => d.predId === l.predId && d.succId === l.succId)) m.createDep.mutate(l);
  };

  /** Indent / outdent the selected rows (several: as one block, in row order). */
  const shift = (dir: "in" | "out") => {
    if (!s) return;
    const picked = selection(useUi.getState());
    if (picked.length <= 1) {
      const id = picked[0];
      if (id) reparent(id, dir === "out" ? outdentPatch(latest(), id) : indentPatch(latest(), id));
      return;
    }
    const order = s.rows.map((r) => r.task.id).filter((id) => picked.includes(id));
    reparentMany(reparentManyPatches(latest(), order, dir));
  };
  /** Duplicates the selected rows (a subtask of a picked row comes with it); the copy is renamed in place. */
  const duplicatePicked = async () => {
    if (!s) return;
    const all = new Set(selection(useUi.getState()));
    const roots = s.rows
      .map((r) => r.task.id)
      .filter((id) => {
        if (!all.has(id)) return false;
        for (let p = s.byId.get(id)?.parentId; p; p = s.byId.get(p)?.parentId) if (all.has(p)) return false;
        return true;
      });
    let last: string | null = null;
    for (const id of roots.reverse()) last = (await duplicate(id)) ?? last;
    if (last && roots.length === 1) useUi.getState().set({ selectedId: last, selectedIds: [last], editingId: last });
  };
  const removePicked = (how?: "reconnect" | "keep" | "plain") => {
    if (!s) return;
    const all = new Set(selection(useUi.getState()));
    // A subtask goes with its picked parent.
    const picked = [...all].filter((id) => {
      if (!s.byId.has(id)) return false;
      for (let p = s.byId.get(id)?.parentId; p; p = s.byId.get(p)?.parentId) if (all.has(p)) return false;
      return true;
    });
    if (picked.length === 1 && picked[0] && !how) remove(picked[0]);
    else void removeTasks(picked, how);
  };

  // Arriving from Calendar › Show in Gantt: scroll its row into view and its bar
  // onto the timeline.
  const revealId = useUi((u) => u.revealId);
  useEffect(() => {
    if (!revealId || !s) return;
    const i = s.rows.findIndex((r) => r.task.id === revealId);
    const grid = gridScroll.current;
    const chartEl = chartScroll.current;
    if (i >= 0 && grid && chartEl) {
      grid.scrollTop = Math.max(0, i * ROW_H - grid.clientHeight / 3);
      chartEl.scrollTop = grid.scrollTop;
    }
    const t = s.result?.times.get(revealId)?.start ?? s.next.get(revealId)?.start;
    if (t != null) requestAnimationFrame(() => chart.current?.reveal(t));
    useUi.getState().set({ revealId: null });
  }, [revealId, s]);

  // The right-click menu's actions.
  useEffect(() =>
    onTaskAction((action, id) => {
      const ui = useUi.getState();
      if (!selection(ui).includes(id)) ui.select(id);
      if (action === "show") {
        // Show in Calendar: that day, with the task selected.
        const t = s?.result?.times.get(id)?.start ?? s?.next.get(id)?.start ?? s?.byId.get(id)?.start;
        ui.set({ calMode: "day", calDate: t ?? null, selectedId: id, selectedIds: [id] });
        void navigate({ to: "/p/$projectId/$view", params: { projectId, view: "calendar" } });
        return;
      }
      if (action === "chain" || action === "unchain") {
        const picked = new Set(selection(ui));
        const order = (s?.rows ?? []).map((r) => r.task.id).filter((x) => picked.has(x));
        if (action === "chain") for (let i = 1; i < order.length; i++) link(order[i - 1] as string, order[i] as string);
        else
          for (const d of s?.data.deps ?? [])
            if (picked.has(d.predId) && picked.has(d.succId)) m.removeDep.mutate(d.id);
        return;
      }
      if (action === "rename") ui.edit(id);
      else if (action === "duplicate") void duplicatePicked();
      else if (action === "indent") shift("in");
      else if (action === "outdent") shift("out");
      // A routine's day (from its bar) isn't a row: remove() asks which days.
      else if (!s?.byId.has(id)) remove(id);
      else if (action === "deleteReconnect") removePicked("reconnect");
      else if (action === "deleteKeep") removePicked("keep");
      else if (action === "deletePlain") removePicked("plain");
      else removePicked();
    }),
  );

  // ---- keyboard ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, dialog, [contenteditable]") || !s) return;
      const ui = useUi.getState();
      const rows = s.rows;
      const i = rows.findIndex((r) => r.task.id === ui.selectedId);
      const sel = i >= 0 ? rows[i]?.task : undefined;
      const key = e.key;
      let handled = true;
      if (key === "ArrowDown" && !e.altKey) ui.select(rows[Math.min(rows.length - 1, i + 1)]?.task.id ?? null);
      else if (key === "ArrowUp" && !e.altKey) ui.select(rows[Math.max(0, i - 1)]?.task.id ?? null);
      // ← folds an open group, else goes to the parent (so ← ← folds the parent), as in file trees.
      else if (key === "ArrowLeft" && sel && !e.altKey) {
        if (rows[i]?.hasChildren && !isCollapsed(ui.collapsed, sel)) ui.toggleCollapsed(sel.id);
        else if (sel.parentId) ui.select(sel.parentId);
      }
      // → opens a folded group, else goes to its first subtask.
      else if (key === "ArrowRight" && sel && !e.altKey && rows[i]?.hasChildren) {
        if (isCollapsed(ui.collapsed, sel)) ui.toggleCollapsed(sel.id);
        else ui.select(rows[i + 1]?.task.id ?? sel.id);
      } else if ((key === "ArrowUp" || key === "ArrowDown") && e.altKey && sel) {
        const p = movePatch(s.data.tasks, sel.id, key === "ArrowUp" ? -1 : 1);
        if (p) update(sel.id, p);
      } else if (key === "Tab" && sel) shift(e.shiftKey ? "out" : "in");
      // Enter or F2 renames (as Finder and Explorer); A adds below, Shift+A adds linked.
      else if ((key === "Enter" || key === "F2") && sel) ui.edit(sel.id);
      else if ((key === "a" || key === "A") && !e.metaKey && !e.ctrlKey && !e.altKey)
        void (e.shiftKey ? addLinked() : addBelow());
      else if ((key === "d" || key === "D") && (e.metaKey || e.ctrlKey) && sel) void duplicatePicked();
      else if ((key === "Delete" || key === "Backspace") && sel) removePicked();
      else if ((key === "n" || key === "N") && !e.metaKey && !e.ctrlKey) ui.set({ newTaskOpen: true });
      else if (!e.metaKey && !e.ctrlKey && !e.altKey && "dDwWmM".includes(key) && key.length === 1)
        chart.current?.fit(({ d: "day", w: "week", m: "month" } as const)[key.toLowerCase() as "d" | "w" | "m"]);
      else if ((key === "t" || key === "T") && !e.metaKey && !e.ctrlKey && !e.altKey) chart.current?.today();
      else if ((key === "+" || key === "=") && !e.metaKey && !e.ctrlKey) chart.current?.zoom(1.5);
      else if ((key === "-" || key === "_") && !e.metaKey && !e.ctrlKey) chart.current?.zoom(1 / 1.5);
      else if (key === "Escape") ui.select(null);
      else handled = false;
      if (handled) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (isLoading) return <div className="p-6 text-muted">Loading…</div>;
  if (error || !s)
    return <div className="p-6 text-now">Could not load the project: {String((error as Error)?.message ?? "")}</div>;

  const tz = s.data.project.timezone;
  // Only a plan has a finish; routines and anytime tasks don't.
  const finish = s.result && s.result.finish > s.projectStart ? s.result.finish : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 overflow-hidden border-b border-line bg-panel px-3 py-2 whitespace-nowrap">
        <SidebarToggle />
        <Button variant="primary" onClick={() => useUi.getState().set({ newTaskOpen: true })} title="New task (N)">
          + Task
        </Button>
        <Button size="icon" aria-label="Outdent" title="Outdent (Shift+Tab)" onClick={() => shift("out")}>
          <ListIndentDecrease size={16} aria-hidden />
        </Button>
        <Button size="icon" aria-label="Indent" title="Indent (Tab)" onClick={() => shift("in")}>
          <ListIndentIncrease size={16} aria-hidden />
        </Button>
        <div className="mx-1 h-5 w-px bg-line" />
        <fieldset className="flex gap-0.5 rounded-md border border-line p-0.5">
          <legend className="sr-only">Fit the timeline</legend>
          {FITS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={fit === f.id}
              title={!fit && near === f.id ? `Zoomed to about a ${f.label.toLowerCase()}; click to fit it` : f.title}
              onClick={() => chart.current?.fit(f.id)}
              className={cn(
                "rounded px-2 py-0.5",
                fit === f.id
                  ? "bg-chip text-ink"
                  : !fit && near === f.id
                    ? "text-ink outline outline-1 -outline-offset-1 outline-dashed outline-faint"
                    : "text-muted",
              )}
            >
              {f.label}
            </button>
          ))}
        </fieldset>
        <div className="mx-1 h-5 w-px bg-line" />
        <Button
          size="icon"
          variant="ghost"
          aria-label="Previous"
          title="Previous"
          onClick={() => chart.current?.step(-1)}
        >
          ‹
        </Button>
        <h2 data-testid="gantt-period" className="min-w-32 text-center text-sm font-semibold">
          {title}
        </h2>
        <Button size="icon" variant="ghost" aria-label="Next" title="Next" onClick={() => chart.current?.step(1)}>
          ›
        </Button>
        <Button variant="ghost" onClick={() => chart.current?.today()} title="Today (T)">
          Today
        </Button>
        {/* Order, as in Calendar: view switcher, date navigation, Today, view options. */}
        <div className="mx-1 h-5 w-px bg-line" />
        <label className="flex items-center gap-1.5 text-muted">
          <input
            type="checkbox"
            checked={showCritical}
            onChange={(e) => useUi.getState().set({ showCritical: e.target.checked })}
          />
          Critical path
        </label>
        <label className="flex items-center gap-1.5 text-muted" title="Logged time as a thin dark bar under each task">
          <input
            type="checkbox"
            checked={showActuals}
            onChange={(e) => useUi.getState().set({ showActuals: e.target.checked })}
          />
          Actuals
        </label>
        <div className="flex-1" />
        <ProjectStart
          value={s.projectStart}
          tz={tz}
          onChange={async (t, days, move) => {
            const shift = shiftProject(s.data.tasks, s.data.logs, days, tz, move);
            await kedo.updateProject(projectId, { startAt: t });
            if (shift.tasks.length || shift.logs.length)
              await kedo.applyPatches(
                shift.tasks,
                shift.logs.map((l) => ({ id: l.id, patch: { startedAt: l.startedAt, endedAt: l.endedAt } })),
              );
            await qc.invalidateQueries({ queryKey: projectKey(projectId) });
            if (shift.tasks.length || shift.logs.length)
              toast(
                `Moved ${shift.tasks.length} task(s)${shift.logs.length ? ` and ${shift.logs.length} time log(s)` : ""} by ${days} day(s).`,
              );
          }}
        />
        {finish != null && (
          <span className="min-w-0 truncate text-muted" title="The plan finishes">
            → {fmtWhen(finish, tz, s.projectStart)}
          </span>
        )}
        <DetailsToggle />
      </div>

      {s.cycle && (
        <div role="alert" className="bg-warn-bg px-4 py-2 text-warn-fg">
          These tasks wait for each other in a loop, so they can't be scheduled:{" "}
          {s.cycle.map((id) => `${s.wbs.get(id)} ${s.byId.get(id)?.name}`).join(", ")}. Remove one of their links.
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <TaskGrid
          s={s}
          people={peopleMap}
          tags={tagMap}
          overlapIds={derived.overlapIds}
          violationIds={derived.violationIds}
          onRename={(id, name) => update(id, { name })}
          onDuration={(id, durationMin) => update(id, { durationMin })}
          onPinStart={(id, t) => update(id, { mode: "manual", pinnedStart: t })}
          onPreds={setPreds}
          onDiscardNew={(id) => {
            // Enter then Esc without typing: as if nothing happened.
            const rows = s.rows;
            const i = rows.findIndex((r) => r.task.id === id);
            useUi.getState().select(rows[i - 1]?.task.id ?? rows[i + 1]?.task.id ?? null);
            m.remove.mutate(id);
          }}
          onMoveBefore={(id, beforeId) => void moveInto(id, beforeId)}
          scrollRef={gridScroll}
          onScroll={() => sync("grid")}
        />
        <GanttChart
          s={s}
          people={peopleMap}
          now={now}
          logs={showActuals ? s.data.logs : []}
          overlapRanges={derived.overlapRanges}
          violatedDeps={derived.violatedDeps}
          onMove={(id, t) => update(id, { mode: "manual", pinnedStart: t })}
          onResize={(id, d) => update(id, { durationMin: d })}
          onLink={link}
          scrollRef={chartScroll}
          onScroll={() => sync("chart")}
          controls={chart}
          onTitle={(t, n) => {
            setTitle(t);
            setNear(n);
          }}
        />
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
        <span>{s.data.tasks.length} tasks</span>
        <SelectionSum s={s} />
        {s.result && s.result.violations.length > 0 && (
          <span className="text-warn-fg">{s.result.violations.length} broken link(s)</span>
        )}
        {s.result && s.result.overlaps.length > 0 && (
          <span className="text-warn-fg">{s.result.overlaps.length} overlap(s)</span>
        )}
        <KeyHints
          keys={[
            ["A", Plus, "add a task below the selected one"],
            ["⇧A", Link, "add a task linked after the selected one"],
            ["Enter", Pencil, "rename the selected task"],
            ["Tab", ListIndentIncrease, "indent (⇧Tab outdents)"],
            ["Del", Trash2, "delete the selected tasks"],
            ["N", SquarePlus, "a new task, with the form or as text"],
            ["D W M", CalendarRange, "fit a day, a week or a month"],
            ["+ −", ZoomIn, "zoom in or out"],
            ["⇧ wheel", MoveHorizontal, "move along the timeline"],
            ["drag", Hand, "drag the timeline to move along it"],
            ["right + wheel", ZoomIn, "hold the right button and turn the wheel to zoom"],
            ["?", Keyboard, "all the keyboard shortcuts"],
          ]}
        />
      </footer>

      <NewTaskDialog s={s} people={people} tags={tags} m={m} />
      <Toast />
    </div>
  );
}

/** "3 selected · 2h 15m · 09:00–11:15": the picked rows' total and span (several rows only). */
function SelectionSum({ s }: { s: NonNullable<ReturnType<typeof useProjectView>["s"]> }) {
  const picked = useUi((u) => selection(u).join(","));
  const ids = picked ? picked.split(",") : [];
  if (ids.length < 2) return null;
  const tz = s.data.project.timezone;
  const parents = new Set(s.data.tasks.flatMap((t) => (t.parentId ? [t.parentId] : [])));
  const times = ids.flatMap((id) => {
    const t = s.result?.times.get(id) ?? s.next.get(id);
    return t ? [{ id, ...t }] : [];
  });
  // A group counts as its span; its own subtasks among the picked rows would count twice.
  const inPicked = (id: string) => {
    for (let p = s.byId.get(id)?.parentId; p; p = s.byId.get(p)?.parentId) if (ids.includes(p)) return true;
    return false;
  };
  const total = times
    .filter((t) => !inPicked(t.id))
    .reduce(
      (a, t) => a + (parents.has(t.id) ? t.end - t.start : (s.byId.get(t.id)?.durationMin ?? t.end - t.start)),
      0,
    );
  const from = Math.min(...times.map((t) => t.start));
  const to = Math.max(...times.map((t) => t.end));
  return (
    <span className="text-ink" title="Total of the selected rows; then the first start to the last end">
      {ids.length} selected · {fmtDur(total) || "0m"}
      {times.length > 0 && ` · ${fmtWhen(from, tz, from)}–${fmtWhen(to, tz, from)}`}
    </span>
  );
}
