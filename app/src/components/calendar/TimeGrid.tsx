// Week / Day grid: one column per day (or per person, in Day › Split by person).
// Events can be dragged (move, or resize from the bottom edge); Inbox tasks are
// dropped here to give them a start. Logged time shows as a dark strip.
import {
  assigneesOf,
  type Entry,
  isUnscheduled,
  layoutLanes,
  type Person,
  type Task,
  type TimeLog,
  type Tracker,
} from "@kedo/core";
import { type PointerEvent as RPointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { entrySummary } from "@/lib/entries";
import { fmtClock, fmtDur } from "@/lib/format";
import { isDoubleClick, openTaskMenu, useUi } from "@/lib/store";
import { cn } from "@/lib/utils";

export const TASK_MIME = "application/x-kedo-task";
const SNAP = 15;
const GUTTER = 52;

export interface Column {
  key: string;
  /** Start of the local day shown in this column. */
  dayStart: number;
  /** Length of that day in minutes (23/25 on DST days). */
  dayLen: number;
  label: string;
  sub?: string;
  highlight?: boolean;
  /** Split by person: the person of this column (null = nobody). Undefined when not split. */
  personId?: string | null;
}

export interface CalTask {
  task: Task;
  start: number;
  end: number;
  overlap: boolean;
}

export interface TimeGridProps {
  columns: Column[];
  items: CalTask[];
  logs: readonly TimeLog[];
  /** Tracker entries: the lane at the right of each column. */
  entries?: readonly Entry[];
  trackers?: ReadonlyMap<string, Tracker>;
  people: Map<string, Person>;
  tz: string;
  now: number;
  hourPx: number;
  /** Changes when the visible range changes (re-scrolls to the first event). */
  rangeKey: string;
  /** `personId`: the column it was dropped in; `fromPersonId`: the column it came from. */
  onMove: (id: string, start: number, personId?: string | null, fromPersonId?: string | null) => void;
  onResize: (id: string, durationMin: number) => void;
  onCreateAt: (start: number, personId?: string | null) => void;
}

interface Drag {
  id: string;
  kind: "move" | "resize";
  x0: number;
  y0: number;
  /** Minutes between the event start and the grab point. */
  grab: number;
  start: number;
  end: number;
  colIdx: number;
  moved: boolean;
  /** Preview */
  pStart: number;
  pEnd: number;
  pCol: number;
}

const snap = (m: number) => Math.round(m / SNAP) * SNAP;

export function TimeGrid(p: TimeGridProps) {
  const { columns, tz } = p;
  const ppm = p.hourPx / 60;
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const selectedId = useUi((u) => u.selectedId);

  // Events per column, clipped to the day, with lanes.
  const perCol = useMemo(() => {
    // Which column an instant (and person) falls in.
    // A task with several people shows in each of their columns.
    const colsFor = (start: number, end: number, who: string[]) =>
      columns
        .map((c, i) => ({ c, i }))
        .filter(
          ({ c }) =>
            start < c.dayStart + c.dayLen &&
            Math.max(end, start + 1) > c.dayStart &&
            (c.personId === undefined || (c.personId === null ? !who.length : who.includes(c.personId))),
        );
    const out = columns.map(() => [] as (CalTask & { top: number; bottom: number })[]);
    for (const it of p.items)
      for (const { c, i } of colsFor(it.start, it.end, assigneesOf(it.task)))
        out[i]?.push({
          ...it,
          top: Math.max(it.start, c.dayStart) - c.dayStart,
          bottom: Math.min(it.end, c.dayStart + c.dayLen) - c.dayStart,
        });
    return out.map((list) => ({
      list,
      lanes: layoutLanes(list.map((e) => ({ id: e.task.id, start: e.top, end: e.bottom }))),
    }));
  }, [columns, p.items]);

  const logsPerCol = useMemo(
    () =>
      columns.map((c) =>
        p.logs
          .filter((l) => {
            const e = l.endedAt ?? p.now;
            return (
              l.startedAt < c.dayStart + c.dayLen &&
              e > c.dayStart &&
              (c.personId === undefined || c.personId === l.personId)
            );
          })
          .map((l) => ({
            id: l.id,
            running: l.endedAt == null,
            top: Math.max(l.startedAt, c.dayStart) - c.dayStart,
            bottom: Math.min(l.endedAt ?? p.now, c.dayStart + c.dayLen) - c.dayStart,
          })),
      ),
    [columns, p.logs, p.now],
  );

  const entriesPerCol = useMemo(() => {
    // Split by person: an entry of someone without a column shows in the first one.
    const shownPeople = new Set(columns.map((c) => c.personId));
    return columns.map((c, ci) =>
      (p.entries ?? [])
        .filter(
          (e) =>
            e.at < c.dayStart + c.dayLen &&
            (e.end ?? e.at + 1) > c.dayStart &&
            (c.personId === undefined || c.personId === e.personId || (ci === 0 && !shownPeople.has(e.personId))),
        )
        .map((e) => ({
          e,
          top: Math.max(e.at, c.dayStart) - c.dayStart,
          bottom: e.end == null ? null : Math.min(e.end, c.dayStart + c.dayLen) - c.dayStart,
          slot: 0,
        }))
        .map((x, k, all) => {
          // Entries close in time sit side by side (right to left), so each can be clicked.
          const near = all.slice(0, k).filter((y) => Math.abs(y.top - x.top) * ppm < 18);
          x.slot = near.length ? Math.max(...near.map((y) => y.slot)) + 1 : 0;
          return x;
        }),
    );
  }, [columns, p.entries, ppm]);

  // Scroll to the first event of the range (or 08:00), once per range — and
  // again when its events arrive after the first render.
  const scrolledFor = useRef("");
  useEffect(() => {
    const el = scrollRef.current;
    const firsts = perCol.flatMap((c) => c.list.map((e) => e.top));
    const key = `${p.rangeKey}:${firsts.length > 0}`;
    if (!el || scrolledFor.current === key) return;
    scrolledFor.current = key;
    const nowCol = columns.find((c) => p.now >= c.dayStart && p.now < c.dayStart + c.dayLen);
    const first = Math.min(...firsts, nowCol ? p.now - nowCol.dayStart : 8 * 60, 8 * 60);
    el.scrollTop = Math.max(0, (first - 60) * ppm);
  }, [p.rangeKey, perCol, columns, p.now, ppm]);

  // ---- pointer: drag events ----
  const pointAt = (clientX: number, clientY: number) => {
    const r = bodyRef.current?.getBoundingClientRect();
    if (!r) return null;
    const w = (r.width - GUTTER) / columns.length;
    const colIdx = Math.max(0, Math.min(columns.length - 1, Math.floor((clientX - r.left - GUTTER) / w)));
    return { colIdx, minute: (clientY - r.top) / ppm };
  };

  const begin = (e: RPointerEvent, it: CalTask & { top: number }, colIdx: number, kind: Drag["kind"]) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const pt = pointAt(e.clientX, e.clientY);
    if (!pt) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    useUi.getState().select(it.task.id);
    setDrag({
      id: it.task.id,
      kind,
      x0: e.clientX,
      y0: e.clientY,
      grab: pt.minute - it.top,
      start: it.start,
      end: it.end,
      colIdx,
      moved: false,
      pStart: it.start,
      pEnd: it.end,
      pCol: colIdx,
    });
  };

  const move = (e: RPointerEvent) => {
    if (!drag) return;
    const moved = drag.moved || Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) > 4;
    const pt = pointAt(e.clientX, e.clientY);
    if (!pt || !moved) return;
    const col = columns[drag.kind === "move" ? pt.colIdx : drag.colIdx];
    if (!col) return;
    if (drag.kind === "move") {
      const pStart = col.dayStart + snap(pt.minute - drag.grab);
      setDrag({ ...drag, moved, pStart, pEnd: pStart + (drag.end - drag.start), pCol: pt.colIdx });
    } else {
      const pEnd = Math.max(drag.start + SNAP, col.dayStart + snap(pt.minute));
      setDrag({ ...drag, moved, pEnd });
    }
  };

  const end = () => {
    if (!drag) return;
    setDrag(null);
    if (!drag.moved) {
      if (isDoubleClick(drag.id)) useUi.getState().open(drag.id);
      return;
    }
    if (drag.kind === "resize") {
      if (drag.pEnd !== drag.end) p.onResize(drag.id, drag.pEnd - drag.start);
      return;
    }
    const col = columns[drag.pCol];
    const from = columns[drag.colIdx];
    const personChanged = col?.personId !== undefined && col.personId !== from?.personId;
    if (drag.pStart !== drag.start || personChanged)
      p.onMove(drag.id, drag.pStart, personChanged ? col?.personId : undefined, from?.personId);
  };

  // ---- drop from the Inbox (HTML5 drag and drop) ----
  const [dropAt, setDropAt] = useState<{ col: number; minute: number } | null>(null);
  const dropPoint = (e: React.DragEvent) => {
    const pt = pointAt(e.clientX, e.clientY);
    return pt ? { col: pt.colIdx, minute: Math.max(0, snap(pt.minute - 10)) } : null;
  };

  const hours = Array.from({ length: 24 }, (_, h) => h);
  const height = 24 * p.hourPx;
  const nowTop = (c: Column) =>
    p.now >= c.dayStart && p.now < c.dayStart + c.dayLen ? (p.now - c.dayStart) * ppm : null;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-panel">
      {/* column headers */}
      {/* Both rows reserve the scrollbar's width, so header and day columns line up. */}
      <div className="flex shrink-0 border-b border-line" style={{ overflowY: "hidden", scrollbarGutter: "stable" }}>
        <div style={{ width: GUTTER }} className="shrink-0" />
        {columns.map((c) => (
          <div
            key={c.key}
            className={cn(
              "flex min-w-0 flex-1 flex-col items-center gap-0.5 border-l border-line py-1.5",
              c.highlight && "text-accent",
            )}
          >
            <span className="truncate text-xs font-semibold">{c.label}</span>
            {c.sub && <span className="text-[11px] text-muted">{c.sub}</span>}
          </div>
        ))}
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto" style={{ scrollbarGutter: "stable" }}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer drags and drops; the inspector edits times by keyboard */}
        <div
          ref={bodyRef}
          data-testid="calendar-grid"
          className="relative flex"
          style={{ height }}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={() => setDrag(null)}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(TASK_MIME)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setDropAt(dropPoint(e));
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null);
          }}
          onDrop={(e) => {
            const id = e.dataTransfer.getData(TASK_MIME);
            const at = dropPoint(e);
            setDropAt(null);
            const col = at && columns[at.col];
            if (!id || !at || !col) return;
            e.preventDefault();
            p.onMove(id, col.dayStart + at.minute, col.personId);
          }}
        >
          {/* hour gutter */}
          <div style={{ width: GUTTER }} className="relative shrink-0">
            {hours.map((h) => (
              <div
                key={h}
                className="absolute right-2 -translate-y-1/2 text-[11px] text-muted tabular-nums"
                style={{ top: h * p.hourPx }}
              >
                {h === 0 ? "" : `${String(h).padStart(2, "0")}:00`}
              </div>
            ))}
          </div>

          {columns.map((c, ci) => {
            const { list, lanes } = perCol[ci] ?? { list: [], lanes: new Map() };
            const nt = nowTop(c);
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: double-click on an empty slot is a mouse shortcut for + Task
              <div
                key={c.key}
                data-col={c.label}
                className="relative min-w-0 flex-1 border-l border-line"
                style={{
                  backgroundImage: `linear-gradient(to bottom, var(--color-line-soft) 1px, transparent 1px)`,
                  backgroundSize: `100% ${p.hourPx}px`,
                }}
                onPointerDown={(e) => e.target === e.currentTarget && useUi.getState().select(null)}
                onDoubleClick={(e) => {
                  if (e.target !== e.currentTarget) return;
                  const pt = pointAt(e.clientX, e.clientY);
                  if (pt) p.onCreateAt(c.dayStart + Math.floor(pt.minute / 30) * 30, c.personId);
                }}
              >
                {/* logged time */}
                {logsPerCol[ci]?.map((l) => (
                  <div
                    key={l.id}
                    title={l.running ? "Timer running" : "Logged time"}
                    className={cn("absolute left-0 w-[3px] rounded-sm bg-ink", l.running && "animate-pulse")}
                    style={{ top: l.top * ppm, height: Math.max(2, (l.bottom - l.top) * ppm) }}
                  />
                ))}

                {/* tracker lane: moments as icons, spans as thin bars */}
                {entriesPerCol[ci]?.map(({ e, top, bottom, slot }) => {
                  const t = p.trackers?.get(e.trackerId ?? "");
                  const when = e.end == null ? fmtClock(e.at, tz) : `${fmtClock(e.at, tz)}–${fmtClock(e.end, tz)}`;
                  const what = entrySummary(t, e);
                  const label = `${t?.name ?? "Entry"} ${when}${what ? ` · ${what}` : ""}`;
                  return (
                    <button
                      key={e.id}
                      type="button"
                      aria-label={label}
                      title={`${label}\nClick to change`}
                      data-entry={t?.name}
                      onPointerDown={(ev) => ev.stopPropagation()}
                      onClick={() => useUi.getState().set({ entryEdit: { id: e.id, tz } })}
                      className="absolute z-20 flex w-5 flex-col items-center"
                      style={{ top: top * ppm - (bottom == null ? 9 : 0), right: 2 + slot * 20 }}
                    >
                      <span className="text-[13px] leading-[18px]" aria-hidden>
                        {t?.icon || "•"}
                      </span>
                      {bottom != null && (
                        <span
                          aria-hidden
                          className="w-1 rounded-sm bg-accent/60"
                          style={{ height: Math.max(2, (bottom - top) * ppm - 18) }}
                        />
                      )}
                    </button>
                  );
                })}

                {list.map((it) => {
                  const ln = lanes.get(it.task.id) ?? { lane: 0, lanes: 1 };
                  const d = drag?.id === it.task.id && drag.moved ? drag : null;
                  const hidden = d && d.kind === "move";
                  return (
                    <Event
                      key={it.task.id}
                      it={it}
                      top={it.top * ppm}
                      height={Math.max(
                        18,
                        ((d?.kind === "resize" ? d.pEnd - it.start : 0) || it.bottom - it.top) * ppm,
                      )}
                      lane={ln.lane}
                      lanes={ln.lanes}
                      ghost={!!hidden}
                      selected={selectedId === it.task.id}
                      person={it.task.assigneeId ? p.people.get(it.task.assigneeId) : undefined}
                      tz={tz}
                      logs={p.logs}
                      onPointerDown={(e, kind) => begin(e, it, ci, kind)}
                    />
                  );
                })}

                {/* move preview */}
                {drag?.moved && drag.kind === "move" && drag.pCol === ci && (
                  <div
                    className="pointer-events-none absolute right-1 left-1.5 z-20 rounded-md border-2 border-dashed border-accent bg-accent-soft/70 px-1.5 text-xs font-semibold text-accent"
                    style={{
                      top: (drag.pStart - c.dayStart) * ppm,
                      height: Math.max(18, (drag.pEnd - drag.pStart) * ppm),
                    }}
                  >
                    {fmtClock(drag.pStart, tz)}
                  </div>
                )}
                {dropAt?.col === ci && (
                  <div
                    className="pointer-events-none absolute right-1 left-1.5 z-20 h-7 rounded-md border-2 border-dashed border-accent bg-accent-soft/70 px-1.5 text-xs font-semibold text-accent"
                    style={{ top: dropAt.minute * ppm }}
                  >
                    {fmtClock(c.dayStart + dropAt.minute, tz)}
                  </div>
                )}

                {nt != null && (
                  <div className="pointer-events-none absolute right-0 left-0 z-10 h-0.5 bg-now" style={{ top: nt }}>
                    <div className="absolute -top-[3px] -left-[4px] h-2 w-2 rounded-full bg-now" />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Event(props: {
  it: CalTask & { top: number; bottom: number };
  top: number;
  height: number;
  lane: number;
  lanes: number;
  ghost: boolean;
  selected: boolean;
  person?: Person;
  tz: string;
  logs: readonly TimeLog[];
  onPointerDown: (e: RPointerEvent, kind: Drag["kind"]) => void;
}) {
  const { it, tz } = props;
  const t = it.task;
  const color = props.person?.color ?? "var(--color-faint)";
  const done = t.doneAt != null;
  const running = props.logs.some((l) => l.taskId === t.id && l.endedAt == null);
  const milestone = t.kind === "milestone";
  const w = 100 / props.lanes;
  const time = it.end > it.start ? `${fmtClock(it.start, tz)}–${fmtClock(it.end, tz)}` : fmtClock(it.start, tz);
  const checked = t.checklist.filter((c) => c.done).length;
  const meta = [
    time,
    props.person?.name,
    t.checklist.length ? `☑ ${checked}/${t.checklist.length}` : "",
    t.mode === "manual" && !isUnscheduled(t) && !t.checklist.length ? "manual" : "",
    t.optional ? "optional" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const badge = running ? "in progress" : done ? "done" : it.overlap ? "overlap" : "";

  return (
    <div
      aria-hidden="true"
      data-task={t.name}
      title={`${t.name}\n${meta}${it.end > it.start ? ` (${fmtDur(it.end - it.start)})` : ""}\nDrag to move · drag the bottom edge to resize`}
      onPointerDown={(e) => props.onPointerDown(e, "move")}
      onContextMenu={(e) => {
        useUi.getState().select(t.id);
        openTaskMenu(e, { id: t.id, name: t.name, start: it.start, end: it.end, tz, where: "calendar" });
      }}
      className={cn(
        "absolute z-[1] flex cursor-grab flex-col overflow-hidden rounded-md px-1.5 py-0.5 text-xs leading-tight active:cursor-grabbing",
        props.ghost && "opacity-30",
        done && "opacity-55",
        props.selected && "z-[2] ring-2 ring-ink",
        running && !props.selected && "ring-2 ring-ink/70",
      )}
      style={{
        top: props.top,
        height: props.height - 2,
        left: `calc(${props.lane * w}% + 5px)`,
        width: `calc(${w}% - 7px)`,
        background: milestone ? "var(--color-panel)" : `color-mix(in srgb, ${color} 13%, transparent)`,
        borderLeft: `3px ${t.optional ? "dashed" : "solid"} ${color}`,
        color: "var(--color-ink)",
      }}
    >
      <div className="flex items-start gap-1">
        <span className={cn("truncate font-semibold", done && "line-through")}>
          {milestone ? "◆ " : ""}
          {t.name}
        </span>
        {badge && (
          <span
            className={cn(
              "ml-auto shrink-0 rounded px-1 text-[10px] font-semibold",
              badge === "in progress" && "bg-ink text-panel",
              badge === "done" && "bg-ok-bg text-ok-fg",
              badge === "overlap" && "bg-warn-bg text-warn-fg",
            )}
          >
            {badge}
          </span>
        )}
      </div>
      {props.height > 30 && <span className="truncate text-muted">{meta}</span>}
      {!milestone && (
        <div
          title="Drag to change the duration"
          onPointerDown={(e) => props.onPointerDown(e, "resize")}
          className="absolute right-0 bottom-0 left-0 h-1.5 cursor-ns-resize"
        />
      )}
    </div>
  );
}
