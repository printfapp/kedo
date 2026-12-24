import {
  assigneesOf,
  type Person,
  parseDuration,
  parseQuickAdd,
  resolveAt,
  startOfLocalDay,
  type Tag,
} from "@kedo/core";
import { ChevronDown, ChevronRight, Columns3Cog } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { WhenButton } from "@/components/ui/WhenPicker";
import { fmtDur, fmtWhen } from "@/lib/format";
import type { Row, Scheduled } from "@/lib/project";
import { GRID_COLS, isCollapsed, openTaskMenu, selection, toast, useUi } from "@/lib/store";
import { cn } from "@/lib/utils";
import { predsText } from "@/lib/view";

export const ROW_H = 36;
export const HEADER_H = 52;
/** Saved widths, sanitised (old saves, fewer columns). */
function useCols(): number[] {
  const saved = useUi((u) => u.gridCols);
  return GRID_COLS.map((c, i) => Math.max(c.min, Number(saved?.[i]) || c.width));
}
const template = (w: number[]) => w.map((x) => `${x}px`).join(" ");

export interface GridProps {
  s: Scheduled;
  people: Map<string, Person>;
  tags: Map<string, Tag>;
  overlapIds: Set<string>;
  violationIds: Set<string>;
  onRename: (id: string, name: string) => void;
  onDuration: (id: string, min: number) => void;
  /** Typing a start pins it: the task becomes manual. */
  onPinStart: (id: string, start: number) => void;
  /** Esc on the name of a row Enter just added, unchanged: remove it again. */
  onDiscardNew: (id: string) => void;
  /** The "Depends on" cell: replaces the task's predecessors. */
  onPreds: (id: string, text: string) => void;
  /** Drag-and-drop: move `id` just before `beforeId` (null = end of the top level). */
  onMoveBefore: (id: string, beforeId: string | null) => void;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onScroll: () => void;
}

/** Columns that can be switched off. */
const OPTIONAL = ["Dur", "Start", "End", "Depends on", "Who", "Tags"];

export function TaskGrid(p: GridProps) {
  const { s } = p;
  const tz = s.data.project.timezone;
  const cols = useCols();
  const hidden = useUi((u) => u.gridHidden ?? []);
  const pane = useUi((u) => u.gridPane);
  const shown = GRID_COLS.map((c, i) => ({ ...c, i, w: cols[i] as number })).filter((c) => !hidden.includes(c.label));
  const tpl = template(shown.map((c) => c.w));
  const width = shown.reduce((a, c) => a + c.w, 0);
  const paneW = pane == null ? width : Math.min(pane, width);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // Row being dragged by its grip, and the gap it would drop into (row index).
  const [drag, setDrag] = useState<{ id: string; gap: number } | null>(null);
  const startDrag = (e: React.PointerEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    const body = p.scrollRef.current;
    if (!body) return;
    const gapAt = (y: number) => {
      const r = body.getBoundingClientRect();
      return Math.max(0, Math.min(s.rows.length, Math.round((y - r.top + body.scrollTop) / ROW_H)));
    };
    setDrag({ id, gap: gapAt(e.clientY) });
    const move = (ev: PointerEvent) => setDrag({ id, gap: gapAt(ev.clientY) });
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      setDrag(null);
      const gap = gapAt(ev.clientY);
      p.onMoveBefore(id, s.rows[gap]?.task.id ?? null);
    };
    document.body.style.cursor = "grabbing";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (paneW === 0)
    return (
      <button
        type="button"
        aria-label="Show task list"
        title="Show the task list"
        onClick={() => useUi.getState().set({ gridPane: null })}
        className="w-4 shrink-0 border-r border-line bg-panel text-muted hover:bg-ground hover:text-ink"
      >
        ›
      </button>
    );

  return (
    <div className="relative flex shrink-0" style={{ width: paneW + 1 }}>
      <section
        aria-label="Tasks"
        className="flex min-w-0 flex-1 flex-col overflow-y-hidden border-r border-line bg-panel"
        // Scroll sideways only when the list is narrower than its columns.
        style={{ overflowX: paneW < width ? "auto" : "hidden" }}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: right-click shortcut; the columns icon does the same by keyboard */}
        <div
          style={{ height: HEADER_H, gridTemplateColumns: tpl, width }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY });
          }}
          className="group/header relative grid shrink-0 items-end border-b border-line pb-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase"
        >
          {shown.map((c, n) => (
            <div key={c.label} className={cn("relative h-full", n === 0 && "pl-3")}>
              <span className="absolute bottom-0">{c.label}</span>
              <ColumnResizer index={c.i} widths={cols} />
            </div>
          ))}
          <button
            type="button"
            aria-label="Choose columns"
            title="Choose columns (or right-click a column header)"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.right - 176, y: r.bottom + 4 });
            }}
            className="absolute top-1.5 right-1.5 rounded p-1 text-muted opacity-0 group-hover/header:opacity-100 hover:bg-chip hover:text-ink focus-visible:opacity-100"
          >
            <Columns3Cog size={15} aria-hidden="true" />
          </button>
        </div>
        {menu && <ColumnsMenu hidden={hidden} at={menu} onClose={() => setMenu(null)} />}
        <div
          ref={p.scrollRef}
          onScroll={p.onScroll}
          className="no-scrollbar relative min-h-0 flex-1 overflow-y-auto"
          style={{ width }}
        >
          {s.rows.map((r) => (
            <GridRow
              key={r.task.id}
              r={r}
              p={p}
              tz={tz}
              cols={tpl}
              hidden={hidden}
              dragging={drag?.id === r.task.id}
              onGrip={startDrag}
            />
          ))}
          {drag && (
            <div
              aria-hidden="true"
              data-testid="drop-line"
              className="pointer-events-none absolute right-0 left-0 z-10 h-0.5 bg-accent"
              style={{ top: drag.gap * ROW_H - 1 }}
            />
          )}
          {s.rows.length === 0 && (
            <div className="p-6 text-center text-muted">No tasks yet. Press N or “+ Task” to add one.</div>
          )}
          <div style={{ height: 120 }} />
        </div>
      </section>
      <PaneSplitter width={paneW} max={width} />
    </div>
  );
}

/** Which columns show: opened by the header's columns icon or a right-click on the header. */
function ColumnsMenu({ hidden, at, onClose }: { hidden: string[]; at: { x: number; y: number }; onClose: () => void }) {
  const box = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    const esc = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    box.current?.querySelector("input")?.focus();
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [onClose]);
  const toggle = (label: string) => {
    const next = hidden.includes(label) ? hidden.filter((h) => h !== label) : [...hidden, label];
    useUi.getState().set({ gridHidden: next });
  };
  return (
    <fieldset
      ref={box}
      style={{ left: Math.max(8, at.x), top: at.y }}
      className="fixed z-50 flex w-44 flex-col gap-0.5 rounded-md border border-line bg-panel p-1.5 text-[13px] text-ink shadow-lg"
    >
      <legend className="sr-only">Columns to show</legend>
      <div className="px-1.5 pt-0.5 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Columns</div>
      {OPTIONAL.map((label) => (
        <label key={label} className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-ground">
          <input type="checkbox" checked={!hidden.includes(label)} onChange={() => toggle(label)} />
          {label === "Dur" ? "Duration" : label}
        </label>
      ))}
      <div className="mt-1 border-t border-line-soft px-1.5 pt-1 text-[11px] text-muted"># and Name always show.</div>
    </fieldset>
  );
}

/**
 * The task list's right edge: drag to make the list narrower than its columns
 * (it then scrolls sideways) or almost shut to hide it; double-click fits it.
 */
function PaneSplitter({ width, max }: { width: number; max: number }) {
  const set = (w: number) => {
    const v = Math.round(Math.min(max, w));
    useUi.getState().set({ gridPane: v < 60 ? 0 : v >= max ? null : v });
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable, draggable splitter is the WAI-ARIA window-splitter pattern; <hr> can't be one
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize task list"
      aria-valuenow={width}
      aria-valuemin={0}
      aria-valuemax={max}
      tabIndex={0}
      title="Drag to show less of the task list · double-click to fit its columns"
      onPointerDown={(e) => {
        e.preventDefault();
        const x0 = e.clientX;
        const move = (ev: PointerEvent) => set(width + ev.clientX - x0);
        const up = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          document.body.style.cursor = "";
        };
        document.body.style.cursor = "col-resize";
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      }}
      onDoubleClick={() => useUi.getState().set({ gridPane: null })}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        e.stopPropagation();
        set(width + (e.key === "ArrowLeft" ? -24 : 24));
      }}
      className="group absolute top-0 -right-1.5 bottom-0 z-20 flex w-3 cursor-col-resize justify-center outline-none"
    >
      <span className="h-full w-0.5 bg-transparent group-hover:bg-accent group-focus-visible:bg-accent" />
    </div>
  );
}

/** Drag the right edge of a header cell to resize the column; double-click resets it. */
function ColumnResizer({ index, widths }: { index: number; widths: number[] }) {
  const col = GRID_COLS[index] as (typeof GRID_COLS)[number];
  const setWidth = (w: number) => {
    const next = [...widths];
    next[index] = Math.round(Math.max(col.min, Math.min(800, w)));
    useUi.getState().set({ gridCols: next });
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable, draggable splitter is the WAI-ARIA window-splitter pattern; <hr> can't be one
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${col.label} column`}
      aria-valuenow={widths[index]}
      aria-valuemin={col.min}
      aria-valuemax={800}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={(e) => {
        e.preventDefault();
        const start = e.clientX;
        const w0 = widths[index] ?? col.width;
        const move = (ev: PointerEvent) => setWidth(w0 + ev.clientX - start);
        const up = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          document.body.style.cursor = "";
        };
        document.body.style.cursor = "col-resize";
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      }}
      onDoubleClick={() => setWidth(col.width)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          setWidth((widths[index] ?? col.width) + (e.key === "ArrowLeft" ? -8 : 8));
        }
      }}
      className="group absolute top-1 -right-1.5 bottom-0 z-10 flex w-3 cursor-col-resize justify-center outline-none"
    >
      <span className="h-full w-px bg-line group-hover:w-0.5 group-hover:bg-accent group-focus-visible:w-0.5 group-focus-visible:bg-accent" />
    </div>
  );
}

function GridRow({
  r,
  p,
  tz,
  cols,
  hidden,
  dragging,
  onGrip,
}: {
  r: Row;
  p: GridProps;
  tz: string;
  cols: string;
  hidden: string[];
  dragging: boolean;
  onGrip: (e: React.PointerEvent, id: string) => void;
}) {
  const { task } = r;
  const selected = useUi((u) => selection(u).includes(task.id));
  const editing = useUi((u) => u.editingId === task.id);
  const durEditing = useUi((u) => u.editingDur === task.id);
  const collapsed = useUi((u) => isCollapsed(u.collapsed, task));
  const routine = !!task.repeat;
  // A part of a routine's day (its time comes from the routine).
  const owner = (() => {
    for (
      let t = task.parentId ? p.s.byId.get(task.parentId) : undefined;
      t;
      t = t.parentId ? p.s.byId.get(t.parentId) : undefined
    )
      if (t.repeat) return t;
    return null;
  })();
  const part = !!owner;
  const { select, toggleCollapsed, edit } = useUi.getState();
  // Routines and parts: their next day. Anytime tasks have no time.
  const times = routine || part ? p.s.next.get(task.id) : p.s.result?.times.get(task.id);
  const start = task.anytime ? null : (times?.start ?? (routine || part ? null : task.start));
  const end = task.anytime ? null : (times?.end ?? (routine || part ? null : task.end));
  const who = assigneesOf(task).flatMap((id) => p.people.get(id) ?? []);
  const ref = routine || part ? startOfLocalDay(Math.floor(Date.now() / 60000), tz) : p.s.projectStart;
  // A routine shows its own duration (one day's), not a span.
  const dur = r.summary && !routine && start != null && end != null ? end - start : task.durationMin;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: mouse shortcut only; rows are selected with ↑/↓ (GanttView)
    <div
      aria-current={selected || undefined}
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        // Ctrl/⌘-click adds or removes a row; Shift-click picks the rows in between.
        const ui = useUi.getState();
        const picked = selection(ui);
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          const next = picked.includes(task.id) ? picked.filter((x) => x !== task.id) : [...picked, task.id];
          const last = next[next.length - 1] ?? null;
          ui.set({ selectedId: last, selectedIds: next });
        } else if (e.shiftKey && ui.selectedId) {
          e.preventDefault();
          const ids = p.s.rows.map((x) => x.task.id);
          const a = ids.indexOf(ui.selectedId);
          const b = ids.indexOf(task.id);
          if (a < 0 || b < 0) return select(task.id);
          const range = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
          // The first-picked row stays the anchor (and the one the details panel shows).
          ui.set({ selectedIds: [...new Set([...picked, ...range])] });
        } else select(task.id);
      }}
      onContextMenu={(e) => {
        if (!selection(useUi.getState()).includes(task.id)) select(task.id);
        openTaskMenu(e, {
          id: task.id,
          name: task.name,
          start,
          end,
          tz,
          where: "gantt",
          linked: p.s.data.deps.some((d) => d.predId === task.id),
        });
      }}
      // Double-click: on the name renames it; elsewhere opens the details.
      onDoubleClick={(e) => {
        const el = e.target as HTMLElement;
        if (el.closest("[data-name]")) edit(task.id);
        else if (!el.closest("button, input")) useUi.getState().open(task.id);
      }}
      style={{ height: ROW_H, gridTemplateColumns: cols }}
      className={cn(
        "group/row grid items-center border-b border-line-soft",
        selected && "bg-accent-soft shadow-[inset_3px_0_0_var(--color-accent)]",
        dragging && "opacity-40",
      )}
    >
      <div className="relative pl-3 text-muted tabular-nums">
        <span
          aria-hidden="true"
          data-grip={task.name}
          title="Drag to move (or Alt+↑/↓)"
          onPointerDown={(e) => onGrip(e, task.id)}
          // The glyph comes from CSS so it isn't part of the cell's text.
          className="absolute top-1/2 left-0 -translate-y-1/2 cursor-grab px-0.5 text-[11px] leading-none text-muted opacity-0 select-none group-hover/row:opacity-100 before:content-['⋮⋮'] hover:text-ink"
        />
        {r.wbs}
      </div>
      <div className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: r.depth * 18 }}>
        {r.hasChildren ? (
          <button
            type="button"
            aria-label={collapsed ? "Expand" : "Collapse"}
            title={collapsed ? "Expand" : "Collapse"}
            className="-my-1 flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted hover:bg-chip hover:text-ink"
            onClick={(e) => {
              e.stopPropagation();
              toggleCollapsed(task.id);
            }}
          >
            {collapsed ? <ChevronRight size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
          </button>
        ) : (
          <span className="w-6 shrink-0 text-center text-muted">{task.kind === "milestone" ? "◆" : ""}</span>
        )}
        {editing ? (
          <CellInput
            initial={task.name}
            onCommit={(v) => {
              if (v.trim() && v.trim() !== task.name) p.onRename(task.id, v.trim());
              useUi.getState().set({ editingId: null, newRowId: null });
            }}
            onCancel={() => {
              const fresh = useUi.getState().newRowId === task.id;
              useUi.getState().set({ editingId: null, newRowId: null });
              if (fresh) p.onDiscardNew(task.id);
            }}
            // Tab: save the name and go on to the Duration, as in a spreadsheet.
            onTab={
              hidden.includes("Dur") || (r.summary && !routine) || task.kind === "milestone"
                ? undefined
                : (v) => {
                    if (v.trim() && v.trim() !== task.name) p.onRename(task.id, v.trim());
                    useUi.getState().set({ editingId: null, editingDur: task.id });
                  }
            }
          />
        ) : (
          <span
            data-name
            title="Double-click to rename"
            className={cn(
              "truncate",
              r.summary && !routine && "font-semibold",
              (task.doneAt != null || task.skipped) && "text-muted line-through",
            )}
          >
            {task.name}
          </span>
        )}
        {routine ? (
          <Pill>{`↻ ${task.repeat}`}</Pill>
        ) : (
          task.mode === "manual" &&
          task.pinnedStart != null &&
          !part && (
            <Pill
              title={
                r.summary ? "Fixed start: its subtasks don't start earlier (details panel › Make auto)" : "Fixed start"
              }
            >
              manual
            </Pill>
          )
        )}
        {part && <Pill title="A part of the routine's day: each day gets a copy">part</Pill>}
        {task.anytime && <Pill>anytime</Pill>}
        {task.optional && (
          <Pill title={task.skipped ? "Optional, won't happen: takes no time" : "Optional: may or may not happen"}>
            {task.skipped ? "skipped" : "maybe"}
          </Pill>
        )}
        {task.checklist.length > 0 &&
          (routine ? (
            <Pill title="Checklist items each day gets">{`☑ ${task.checklist.length} items`}</Pill>
          ) : (
            <Pill title="Checklist: items ticked / all items">{`☑ ${task.checklist.filter((c) => c.done).length}/${task.checklist.length}`}</Pill>
          ))}
        {p.overlapIds.has(task.id) && <Pill warn>overlap</Pill>}
        {owner && !task.repeat && p.s.overrun.has(task.id) && (
          <Pill warn title={`Ends after ${owner.name} (${fmtDur(owner.durationMin)})`}>
            runs over
          </Pill>
        )}
        {p.violationIds.has(task.id) && <Pill warn>link broken</Pill>}
      </div>
      {!hidden.includes("Dur") && (
        <EditableCell
          value={task.kind === "milestone" ? "—" : fmtDur(dur)}
          disabled={(r.summary && !routine) || task.kind === "milestone"}
          label="Duration"
          open={durEditing}
          onOpened={() => useUi.getState().set({ editingDur: null })}
          onCommit={(v) => {
            const m = parseDuration(v);
            if (m == null || m < 0) return;
            p.onDuration(task.id, m);
            // New tasks start with the last duration chosen.
            useUi.getState().set({ newTaskDur: m });
          }}
        />
      )}
      {!hidden.includes("Start") && (
        <WhenButton
          value={start}
          tz={tz}
          title={`Start · ${task.name}`}
          name="Start"
          // A routine's or part's time is changed in the details panel (it asks which days).
          disabled={r.summary || routine || part || task.anytime}
          fallback={ref}
          parseText={(v) => {
            const at = parseQuickAdd(`x !${v.trim()}`).at;
            return at ? resolveAt(at, start ?? ref, tz).start : null;
          }}
          note="Sets a fixed start (the task becomes manual)."
          onSet={(t) => p.onPinStart(task.id, t)}
          className="truncate pr-2 text-left tabular-nums hover:text-accent"
          buttonTitle="Start — click to pick a date and time"
        >
          {task.anytime ? "anytime" : fmtWhen(start, tz, ref)}
        </WhenButton>
      )}
      {!hidden.includes("End") && (
        <WhenButton
          value={end}
          tz={tz}
          title={`End · ${task.name}`}
          name="End"
          disabled={r.summary || routine || part || task.anytime || task.kind === "milestone" || start == null}
          parseText={(v) => {
            const at = parseQuickAdd(`x !${v.trim()}`).at;
            return at ? resolveAt(at, start ?? ref, tz).start : null;
          }}
          note="Changes the duration; the start stays."
          onSet={(t) => {
            if (start != null && t >= start) p.onDuration(task.id, t - start);
            else toast("The end must be a time after the start.");
          }}
          className="truncate pr-2 text-left text-muted tabular-nums hover:text-accent"
          buttonTitle="End — click to pick a date and time"
        >
          {fmtWhen(end, tz, ref)}
        </WhenButton>
      )}
      {!hidden.includes("Depends on") && (
        <EditableCell
          value={predsText(p.s.data.deps, task.id, p.s.wbs)}
          label="Depends on (1.1, ss:1.2+10m)"
          onCommit={(v) => p.onPreds(task.id, v)}
        />
      )}
      {!hidden.includes("Who") && (
        <div className="flex min-w-0 items-center gap-1.5" title={who.map((x) => x.name).join(", ")}>
          {who.map((x) => (
            <span key={x.id} className="-mr-1 h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: x.color }} />
          ))}
          <span className="ml-1 truncate">{who.map((x) => x.name).join(", ")}</span>
        </div>
      )}
      {!hidden.includes("Tags") && (
        <div className="truncate text-muted">
          {task.tagIds
            .map((id) => p.tags.get(id)?.name)
            .filter(Boolean)
            .map((n) => `#${n}`)
            .join(" ")}
        </div>
      )}
    </div>
  );
}

function Pill({ children, warn, title }: { children: string; warn?: boolean; title?: string }) {
  return (
    <span
      title={title}
      className={cn(
        "shrink-0 rounded px-1.5 py-px text-[10px] font-semibold",
        warn ? "bg-warn-bg text-warn-fg" : "bg-chip text-muted",
      )}
    >
      {children}
    </span>
  );
}

function EditableCell(props: {
  value: string;
  disabled?: boolean;
  label: string;
  onCommit: (v: string) => void;
  /** Opens it for editing from outside (Tab from the name). */
  open?: boolean;
  onOpened?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const { open, onOpened } = props;
  useEffect(() => {
    if (!open) return;
    setEditing(true);
    onOpened?.();
  }, [open, onOpened]);
  if (editing)
    return (
      <CellInput
        initial={props.value}
        label={props.label}
        onCommit={(v) => {
          setEditing(false);
          if (v !== props.value) props.onCommit(v);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  // Not editable (a group's dates come from its subtasks): plain text, so a click
  // selects the row. A disabled button would swallow the click.
  if (props.disabled) return <span className="truncate pr-2 tabular-nums">{props.value}</span>;
  return (
    <button
      type="button"
      title={`${props.label} — click to edit`}
      onClick={() => setEditing(true)}
      className="min-h-5 min-w-10 truncate pr-2 text-left tabular-nums hover:text-accent"
    >
      {props.value}
    </button>
  );
}

function CellInput(props: {
  initial: string;
  label?: string;
  onCommit: (v: string) => void;
  onCancel: () => void;
  onTab?: (v: string) => void;
}) {
  const done = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === "Tab" && !e.shiftKey && props.onTab) {
      e.preventDefault();
      done.current = true;
      props.onTab(e.currentTarget.value);
    }
    if (e.key === "Enter") props.onCommit(e.currentTarget.value);
    if (e.key === "Escape") {
      // Esc drops what was typed (no save on the blur that follows).
      done.current = true;
      props.onCancel();
    }
  };
  return (
    <input
      ref={ref}
      aria-label={props.label ?? "Name"}
      defaultValue={props.initial}
      onKeyDown={onKey}
      onBlur={(e) => !done.current && props.onCommit(e.currentTarget.value)}
      className="h-7 w-full min-w-0 rounded border border-accent bg-panel px-1.5 text-[13px] outline-none"
    />
  );
}
