import {
  assigneesOf,
  type Day,
  type Dependency,
  dayTaskFor,
  isUnscheduled,
  localParts,
  type Person,
  partition,
  startOfLocalDay,
  type Task,
  type TaskTimes,
  type TimeLog,
} from "@kedo/core";
import { Minus, Plus } from "lucide-react";
import {
  type PointerEvent as RPointerEvent,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { daysIn } from "@/lib/days";
import { fmtClock, fmtDay, fmtDur, fmtWhen } from "@/lib/format";
import type { Row, Scheduled } from "@/lib/project";
import { rightHeld, rightUsed } from "@/lib/rightButton";
import { isDoubleClick, openTaskMenu, useUi } from "@/lib/store";
import {
  clampPx,
  type Fit,
  mondayOf,
  PX_MAX,
  PX_MIN,
  periodAt,
  periodTitle,
  scaleFor,
  ticks,
  unitLabel,
  unitNext,
} from "@/lib/timescale";
import { cn } from "@/lib/utils";
import { Minimap } from "./Minimap";
import { HEADER_H, ROW_H } from "./TaskGrid";

const LEN = { day: 1440, week: 10080, month: 43830 } as const;
const LABEL_W = 220; // room for the label after the last bar
/** Half the diagonal of a milestone's diamond (a 14px square turned 45°). */
const MILESTONE_TIP = 10;

export interface ChartProps {
  s: Scheduled;
  people: Map<string, Person>;
  now: number;
  /** Time logs to draw as actual bars (empty when actuals are hidden). */
  logs: readonly TimeLog[];
  overlapRanges: Map<string, { from: number; to: number }[]>;
  violatedDeps: Set<string>;
  onMove: (id: string, start: number) => void;
  onResize: (id: string, durationMin: number) => void;
  onLink: (predId: string, succId: string) => void;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  /** Filled by the chart: the toolbar's Day/Week/Month, ‹ › and Today. */
  controls: React.Ref<ChartControls>;
  /** What's in view, for the toolbar ("Tue 8 Dec", "December 2026"). */
  onTitle: (title: string, near: Fit | null) => void;
}

export interface ChartControls {
  /** Zoom by a factor around the middle of the view (the − / + buttons). */
  zoom: (factor: number) => void;
  fit: (f: Fit) => void;
  step: (dir: -1 | 1) => void;
  today: () => void;
  /** Bring a time into view (a little from the left) unless it's already there. */
  reveal: (t: number) => void;
}

interface Drag {
  id: string;
  kind: "move" | "resize" | "link";
  x0: number;
  dx: number;
  /** Pointer position in chart-body coordinates (link drags). */
  px: number;
  py: number;
}

export function GanttChart(p: ChartProps) {
  const { s } = p;
  const tz = s.data.project.timezone;
  const px = useUi((u) => u.ganttPx);
  const fit = useUi((u) => u.ganttFit);
  const showCritical = useUi((u) => u.showCritical);
  const selectedId = useUi((u) => u.selectedId);
  const sc = useMemo(() => scaleFor(px), [px]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [viewW, setViewW] = useState(0);
  // Times visited with ‹ › beyond the plan, so the timeline reaches them.
  const [ext, setExt] = useState<[number, number] | null>(null);

  // The plan's span (or the coming week when there's only routines), and the
  // time range drawn: from the Monday a week before it (or today) to well after.
  const { lo, hi, planFrom, planTo } = useMemo(() => {
    let a = s.projectStart;
    let b = s.result?.finish ?? s.projectStart;
    for (const r of s.rows) {
      const t = s.result?.times.get(r.task.id);
      if (t && !r.task.anytime) {
        a = Math.min(a, t.start);
        b = Math.max(b, t.end);
      }
    }
    const today = startOfLocalDay(p.now, tz);
    const hasPlan = b > a;
    const planFrom = hasPlan ? a : today;
    const planTo = hasPlan ? b : today + 7 * 1440;
    // Routines repeat without end: reach their next four weeks.
    const reach = s.data.tasks.some((t) => t.repeat) ? today + 28 * 1440 : today + 7 * 1440;
    a = Math.min(a, today, ext?.[0] ?? a);
    b = Math.max(b, reach, ext?.[1] ?? b);
    const span = (viewW || 800) / px;
    return { lo: mondayOf(a, tz) - 7 * 1440, hi: b + Math.max(14 * 1440, 3 * span), planFrom, planTo };
  }, [s, tz, p.now, viewW, px, ext]);

  // Routines' days in view, and which routine each template row belongs to.
  const routineView = useMemo(() => {
    const part = partition(s.data.tasks);
    if (!part.routines.length) return null;
    const days = daysIn(s, lo, hi);
    const byRoutine = new Map<string, Day[]>();
    for (const d of days) byRoutine.set(d.routine.id, [...(byRoutine.get(d.routine.id) ?? []), d]);
    const owner = new Map<string, string>();
    for (const r of part.routines) {
      owner.set(r.id, r.id);
      for (const t of part.parts.get(r.id) ?? []) owner.set(t.id, r.id);
    }
    return { byRoutine, owner, parts: part.parts };
  }, [s, lo, hi]);

  const x = (t: number) => (t - lo) * px;
  // The overview's bars: the plan's leaves in view order (routines' days aren't shown).
  const overviewBars = useMemo(
    () =>
      s.rows.flatMap((r, row) => {
        const t = s.result?.times.get(r.task.id);
        return t && !r.task.anytime ? [{ row, start: t.start, end: Math.max(t.end, t.start + 1) }] : [];
      }),
    [s],
  );
  const scrollRef = p.scrollRef;

  // ---- what's in view: zoom, fit, ‹ ›, Today ----
  // Show from `t` (at `off` px from the left) at zoom `nextPx`, after the render.
  const pending = useRef<{ t: number; off: number } | null>(null);
  const [, setShowN] = useState(0);
  const live = useRef({ lo, px, viewW, fit, planFrom, planTo });
  live.current = { lo, px, viewW, fit, planFrom, planTo };
  const show = (t: number, nextPx: number, nextFit: Fit | null, off = 0) => {
    const span = live.current.viewW / nextPx;
    if (t < lo + 7 * 1440 || t + 2 * span > hi)
      setExt((e) => [Math.min(e?.[0] ?? t, t), Math.max(e?.[1] ?? t + span, t + span)]);
    pending.current = { t, off };
    useUi.getState().set({ ganttPx: clampPx(nextPx), ganttFit: nextFit });
    setShowN((n) => n + 1);
  };
  const leftTime = () => live.current.lo + (scrollRef.current?.scrollLeft ?? 0) / live.current.px;
  const fitTo = (f: Fit, at: number) => {
    const w = live.current.viewW;
    if (f === "all") {
      const { planFrom: a, planTo: b } = live.current;
      const pad = (b - a) * 0.03;
      show(a - pad, w / (b - a + 2 * pad), "all");
    } else {
      const { start, end } = periodAt(f, at, tz);
      show(start, w / (end - start), f);
    }
  };
  // Zoom (the control at the bottom left, its slider, + −): around the selected
  // task's bar when it's in view, so it stays put; else around the middle.
  const zoomTo = (nextPx: number) => {
    const { viewW: w, px: z } = live.current;
    const from = leftTime();
    const sel = useUi.getState().selectedId;
    const tt = sel ? (s.result?.times.get(sel) ?? s.next.get(sel)) : undefined;
    if (tt) {
      // Its middle (a milestone: its time), when that's on screen.
      const mid = (tt.start + tt.end) / 2;
      if (mid >= from && mid <= from + w / z) return show(mid, nextPx, null, (mid - from) * z);
    }
    show(from + w / 2 / z, nextPx, null, w / 2);
  };
  useImperativeHandle(p.controls, () => ({
    zoom: (factor) => zoomTo(live.current.px * factor),
    // The period with today in it when today is in view, else the one in the middle.
    fit: (f) => {
      const from = leftTime();
      const to = from + live.current.viewW / live.current.px;
      fitTo(f, p.now >= from && p.now < to ? p.now : (from + to) / 2);
    },
    step: (dir) => {
      const { fit: f, viewW: w, px: z } = live.current;
      if (f && f !== "all") {
        const cur = periodAt(f, leftTime() + 1, tz);
        fitTo(f, dir > 0 ? cur.end + 1 : cur.start - 1);
      } else show(leftTime() + (dir * w * 0.8) / z, z, null);
    },
    today: () => {
      const { fit: f, viewW: w, px: z } = live.current;
      if (f && f !== "all") fitTo(f, p.now);
      else show(p.now - (w * 0.2) / z, z, f === "all" ? null : f);
    },
    reveal: (t) => {
      const { fit: f, viewW: w, px: z } = live.current;
      const from = leftTime();
      if (t >= from && t < from + w / z) return;
      if (f && f !== "all") fitTo(f, t);
      else show(t - (w * 0.2) / z, z, null);
    },
  }));

  // The scrolled-to window, in steps of a screen, so ticks are drawn only near it.
  const [winQ, setWinQ] = useState(0);
  const lastTitle = useRef("");
  const onTitle = p.onTitle;
  const report = () => {
    const el = scrollRef.current;
    const { lo: l, px: z, viewW: w, fit: f } = live.current;
    if (!el || !w) return;
    setWinQ(Math.floor(el.scrollLeft / w));
    const from = l + el.scrollLeft / z;
    const per = f && f !== "all" ? periodAt(f, from + 1, tz) : { start: from, end: from + w / z };
    const title = periodTitle(f === "all" ? null : f, per.start, per.end, tz);
    // Zoomed by hand: which of Day/Week/Month is closest to the span shown.
    const shown = w / z;
    const near = f
      ? null
      : (["day", "week", "month"] as const).reduce((a, b) =>
          Math.abs(Math.log(shown / LEN[b])) < Math.abs(Math.log(shown / LEN[a])) ? b : a,
        );
    const key = `${title}|${near}`;
    if (key === lastTitle.current) return;
    lastTitle.current = key;
    onTitle(title, near);
  };
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const pd = pending.current;
    if (!el || !pd) return;
    pending.current = null;
    el.scrollLeft = (pd.t - lo) * px - pd.off;
    report();
  });

  // Width of the timeline; a fitted period stays fitted when it changes.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    setViewW(el.clientWidth);
    return () => ro.disconnect();
  }, [scrollRef]);
  const shownFor = useRef("");
  const lastW = useRef(0);
  useEffect(() => {
    if (!viewW) return;
    const { fit: f, planFrom: a, planTo: b, px: z } = live.current;
    // A project (or its start) opened: show the plan, or today when it's running.
    const key = `${s.data.project.id}:${s.projectStart}`;
    if (shownFor.current !== key) {
      shownFor.current = key;
      lastW.current = viewW;
      const focus = Math.min(Math.max(p.now, a), b);
      if (f) fitTo(f, focus);
      else show(focus - (viewW * 0.1) / z, z, null);
      return;
    }
    if (viewW !== lastW.current) {
      lastW.current = viewW;
      if (f) fitTo(f, leftTime() + 1);
    }
  });

  // Wheel (decided 2026-12-10, the usual convention): it scrolls the rows; with Shift
  // or the right mouse button held it moves through time; Ctrl/⌘/Alt+wheel (and
  // pinch) zooms around the pointer. Sideways trackpad swipes keep working, and a
  // drag with the right button held pans (no task menu then).
  // A drag with the right button pans (the app-wide right-button handling keeps
  // the menu from opening after it; lib/rightButton).
  const wheelZoom = useRef({ mult: 1, clientX: 0, frame: 0 });
  // Panning, as in 2D tools: left-drag on empty space (not a
  // bar, handle or button: those carry data-drag), middle-drag anywhere, or
  // right-drag; through time and up / down the rows, with a hand cursor.
  const pan = useRef<{ x: number; y: number; left: number; top: number; button: number; moved: boolean } | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const BIT = { 0: 1, 1: 4, 2: 2 } as Record<number, number>;
    const down = (e: PointerEvent) => {
      const onThing = (e.target as HTMLElement).closest("[data-drag], button, input, a, [role='menu']");
      if (e.button === 2 || e.button === 1 || (e.button === 0 && !onThing)) {
        if (e.button === 1) e.preventDefault(); // no auto-scroll
        pan.current = {
          x: e.clientX,
          y: e.clientY,
          left: el.scrollLeft,
          top: el.scrollTop,
          button: e.button,
          moved: false,
        };
      }
    };
    const move = (e: PointerEvent) => {
      const r = pan.current;
      if (!r) return;
      if (!(e.buttons & (BIT[r.button] ?? 0))) {
        pan.current = null;
        el.style.cursor = "";
        return;
      }
      const dx = e.clientX - r.x;
      const dy = e.clientY - r.y;
      if (!r.moved && Math.abs(dx) + Math.abs(dy) <= 4) return;
      if (!r.moved) {
        r.moved = true;
        // The closed hand while panning; set directly so the chart doesn't re-render mid-drag.
        el.style.cursor = "grabbing";
      }
      if (r.button === 2) rightUsed();
      e.preventDefault();
      el.scrollLeft = r.left - dx;
      el.scrollTop = r.top - dy;
    };
    const up = (e: PointerEvent) => {
      if (pan.current && e.button === pan.current.button) {
        pan.current = null;
        el.style.cursor = "";
      }
    };
    el.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      el.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  });
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const unit = e.deltaMode === 1 ? 16 : 1;
      // Ctrl/⌘/Alt or the right button held: zoom, as steady as the zoom buttons:
      // around the selected task's bar when it's on screen (it stays put), else
      // around the pointer; one wheel step changes the zoom by at most ×1.25.
      if (e.ctrlKey || e.metaKey || e.altKey || rightHeld(e)) {
        e.preventDefault();
        if (rightHeld(e)) rightUsed(); // no menu when the button is released
        // Several wheel events can arrive before the chart redraws: collect them and
        // zoom once per frame, from the zoom actually on screen.
        const step = Math.min(1.25, Math.max(0.8, Math.exp(-(e.deltaY || e.deltaX) * unit * 0.004)));
        const q = wheelZoom.current;
        q.mult *= step;
        q.clientX = e.clientX;
        if (q.frame) return;
        q.frame = requestAnimationFrame(() => {
          const { lo: l, px: z, viewW: w } = live.current;
          const mult = Math.min(1.6, Math.max(0.6, q.mult));
          q.mult = 1;
          q.frame = 0;
          const from = l + el.scrollLeft / z;
          const sel = useUi.getState().selectedId;
          const tt = sel ? (s.result?.times.get(sel) ?? s.next.get(sel)) : undefined;
          const mid = tt ? (tt.start + tt.end) / 2 : null;
          if (mid != null && mid >= from && mid <= from + w / z) show(mid, z * mult, null, (mid - from) * z);
          else {
            const off = q.clientX - el.getBoundingClientRect().left;
            show(l + (el.scrollLeft + off) / z, z * mult, null, off);
          }
        });
        return;
      }
      // Shift (macOS may already turn it into deltaX) or the right button held: through time.
      if (e.shiftKey) {
        e.preventDefault();
        el.scrollLeft += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit;
      }
      // Up and down: GanttView scrolls the list and the timeline together. Sideways swipes: the browser.
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  const width = x(hi) + LABEL_W;
  const height = s.rows.length * ROW_H;
  const logsByTask = useMemo(() => {
    const m = new Map<string, TimeLog[]>();
    for (const l of p.logs) m.set(l.taskId, [...(m.get(l.taskId) ?? []), l]);
    return m;
  }, [p.logs]);
  const rowIndex = useMemo(() => new Map(s.rows.map((r, i) => [r.task.id, i])), [s.rows]);

  // Links between routines (or their parts) hold on each day: one arrow per day
  // in view, red on a day where the later one starts too early.
  const routineLinks = useMemo(() => {
    if (!routineView) return [];
    const out: {
      key: string;
      type: Dependency["type"];
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      bad: boolean;
    }[] = [];
    for (const d of s.data.deps) {
      const po = routineView.owner.get(d.predId);
      const so = routineView.owner.get(d.succId);
      const pi = rowIndex.get(d.predId);
      const si = rowIndex.get(d.succId);
      if (!po || !so || pi == null || si == null) continue;
      const predDays = new Map((routineView.byRoutine.get(po) ?? []).map((day) => [day.date, day]));
      for (const sd of routineView.byRoutine.get(so) ?? []) {
        const pd = predDays.get(sd.date);
        if (!pd) continue;
        const pt = dayTaskFor(pd, d.predId, routineView.parts.get(po) ?? []);
        const st = dayTaskFor(sd, d.succId, routineView.parts.get(so) ?? []);
        const a = pt && pd.times.get(pt.id);
        const b = st && sd.times.get(st.id);
        if (!a || !b) continue;
        const from = d.type === "FS" || d.type === "FF" ? a.end : a.start;
        const to = d.type === "FS" || d.type === "SS" ? b.start : b.end;
        out.push({
          key: `${d.id}:${sd.date}`,
          type: d.type,
          x1: from,
          y1: pi * ROW_H + ROW_H / 2,
          x2: to,
          y2: si * ROW_H + ROW_H / 2,
          bad: from + d.lagMin > to,
        });
      }
    }
    return out;
  }, [routineView, s.data.deps, rowIndex]);

  // Ticks near the scrolled-to window: labels, the header's upper row, faint
  // lines between labels, and weekends.
  const ruler = useMemo(() => {
    const w = viewW || 800;
    const from = Math.max(lo, lo + ((winQ - 1) * w) / px);
    const to = Math.min(hi, lo + ((winQ + 2) * w) / px);
    const span = (u: NonNullable<typeof sc.top>, t: number) => (unitNext(u, t, tz) - t) * px;
    const top = sc.top;
    const tops = top
      ? ticks(top, from, to, tz).map((t) => {
          const w = span(top, t);
          return { t, w, text: unitLabel(top, t, tz, w) };
        })
      : [];
    const topSet = new Set(tops.map((d) => d.t));
    const labels = ticks(sc.label, from, to, tz).map((t) => ({
      t,
      text: unitLabel(sc.label, t, tz, span(sc.label, t)),
      edge: topSet.has(t),
    }));
    const labelSet = new Set(labels.map((l) => l.t));
    const minor = sc.minor ? ticks(sc.minor, from, to, tz).filter((t) => !labelSet.has(t)) : [];
    const weekends =
      1440 * px >= 4
        ? ticks({ kind: "day" }, from, to, tz)
            .filter((t) => [0, 6].includes(localParts(t, tz).weekday))
            .map((t) => ({ t, w: span({ kind: "day" }, t) }))
        : [];
    return {
      tops,
      labels,
      // Period starts that aren't labelled (a month starting mid-week).
      edges: tops.filter((d) => !labelSet.has(d.t)).map((d) => d.t),
      minor,
      weekends,
    };
  }, [sc, lo, hi, px, winQ, viewW, tz]);

  // ---- pointer handling ----
  const snap = (dxPx: number) => Math.round(dxPx / px / sc.snap) * sc.snap;
  const bodyPoint = (e: RPointerEvent) => {
    const r = bodyRef.current?.getBoundingClientRect();
    return { px: e.clientX - (r?.left ?? 0), py: e.clientY - (r?.top ?? 0) };
  };
  const begin = (e: RPointerEvent, id: string, kind: Drag["kind"]) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    useUi.getState().select(id);
    setDrag({ id, kind, x0: e.clientX, dx: 0, ...bodyPoint(e) });
  };
  const moveDrag = (e: RPointerEvent) => {
    if (!drag) return;
    setDrag({ ...drag, dx: e.clientX - drag.x0, ...bodyPoint(e) });
  };
  const end = (e: RPointerEvent) => {
    if (!drag) return;
    const t = s.result?.times.get(drag.id);
    const task = s.byId.get(drag.id);
    const delta = snap(e.clientX - drag.x0);
    if (t && task) {
      if (drag.kind === "move" && delta !== 0) p.onMove(drag.id, t.start + delta);
      // A double-click (no drag) opens the task's details.
      if (drag.kind === "move" && Math.abs(e.clientX - drag.x0) < 4 && isDoubleClick(drag.id))
        useUi.getState().open(drag.id);
      if (drag.kind === "resize" && delta !== 0) p.onResize(drag.id, Math.max(0, task.durationMin + delta));
      if (drag.kind === "link") {
        const target = s.rows[Math.floor(bodyPoint(e).py / ROW_H)];
        if (target && target.task.id !== drag.id) p.onLink(drag.id, target.task.id);
      }
    }
    setDrag(null);
  };

  const preview = (id: string, tt: TaskTimes) => {
    if (!drag || drag.id !== id) return tt;
    const d = snap(drag.dx);
    if (drag.kind === "move") return { ...tt, start: tt.start + d, end: tt.end + d };
    if (drag.kind === "resize") return { ...tt, end: Math.max(tt.start, tt.end + d) };
    return tt;
  };

  const nowX = p.now >= lo && p.now <= hi ? x(p.now) : null;

  return (
    <div className="relative flex min-w-0 flex-1">
      <div
        ref={p.scrollRef}
        onScroll={() => {
          p.onScroll();
          report();
        }}
        data-testid="timeline"
        // A hand over empty space (bars keep their own cursors), closed while panning.
        className="relative min-w-0 flex-1 cursor-grab overflow-auto bg-panel"
      >
        <div style={{ width, minWidth: "100%" }}>
          {/* header */}
          <div
            style={{ height: HEADER_H, width }}
            className="sticky top-0 z-20 border-b border-line bg-panel text-[11px] text-muted"
          >
            {ruler.tops.map((d) => (
              <div
                key={d.t}
                className="absolute top-0 h-1/2 border-l border-field-soft pt-1.5"
                style={{ left: x(d.t), width: d.w }}
              >
                <span className="sticky left-0 px-1.5 font-semibold whitespace-nowrap text-ink">{d.text}</span>
              </div>
            ))}
            {ruler.labels.map((l) => (
              <div
                key={l.t}
                className={cn(
                  "absolute bottom-0 h-1/2 border-l pt-1 pl-1 whitespace-nowrap",
                  l.edge ? "border-field-soft" : "border-line",
                )}
                style={{ left: x(l.t) }}
              >
                {l.text}
              </div>
            ))}
          </div>

          {/* body */}
          <div
            ref={bodyRef}
            className="relative"
            style={{ height: Math.max(height + 120, 200), width }}
            onPointerMove={moveDrag}
            onPointerUp={end}
            onPointerCancel={() => setDrag(null)}
          >
            {/* rulers: weekends, then faint, labelled and period lines */}
            {ruler.weekends.map((d) => (
              <div key={`w${d.t}`} className="absolute top-0 bottom-0 bg-ground" style={{ left: x(d.t), width: d.w }} />
            ))}
            {ruler.minor.map((t) => (
              <div key={`m${t}`} className="absolute top-0 bottom-0 border-l border-line-soft" style={{ left: x(t) }} />
            ))}
            {ruler.edges.map((t) => (
              <div
                key={`e${t}`}
                className="absolute top-0 bottom-0 border-l border-field-soft"
                style={{ left: x(t) }}
              />
            ))}
            {ruler.labels.map((l) => (
              <div
                key={`l${l.t}`}
                className={cn("absolute top-0 bottom-0 border-l", l.edge ? "border-field-soft" : "border-line")}
                style={{ left: x(l.t) }}
              />
            ))}

            {/* rows */}
            {s.rows.map((r, i) => {
              const routineId = routineView?.owner.get(r.task.id);
              if (routineView && routineId)
                return (
                  <RoutineRow
                    key={r.task.id}
                    template={r.task}
                    days={routineView.byRoutine.get(routineId) ?? []}
                    parts={routineView.parts.get(routineId) ?? []}
                    tz={tz}
                    top={i * ROW_H}
                    x={x}
                    person={r.task.assigneeId ? p.people.get(r.task.assigneeId) : undefined}
                    selectedId={selectedId}
                  />
                );
              const tt = s.result?.times.get(r.task.id);
              if (!tt) return null;
              const v = preview(r.task.id, tt);
              return (
                <Bar
                  key={r.task.id}
                  r={r}
                  top={i * ROW_H}
                  left={x(v.start)}
                  w={x(v.end) - x(v.start)}
                  person={r.task.assigneeId ? p.people.get(r.task.assigneeId) : undefined}
                  team={assigneesOf(r.task).flatMap((id) => p.people.get(id) ?? [])}
                  spanMin={v.end - v.start}
                  selected={selectedId === r.task.id}
                  critical={showCritical && tt.critical}
                  overlaps={(p.overlapRanges.get(r.task.id) ?? []).map((o) => ({
                    left: x(o.from),
                    w: x(o.to) - x(o.from),
                  }))}
                  onMenu={(e) => {
                    useUi.getState().select(r.task.id);
                    openTaskMenu(e, {
                      id: r.task.id,
                      name: r.task.name,
                      start: tt.start,
                      end: tt.end,
                      tz,
                      where: "gantt",
                      linked: s.data.deps.some((d) => d.predId === r.task.id),
                    });
                  }}
                  actuals={(logsByTask.get(r.task.id) ?? []).map((l) => ({
                    left: x(l.startedAt),
                    w: x(l.endedAt ?? p.now) - x(l.startedAt),
                    running: l.endedAt == null,
                  }))}
                  onPointerDown={begin}
                />
              );
            })}

            {/* dependency arrows */}
            <svg className="pointer-events-none absolute inset-0" width={width} height={height} aria-hidden="true">
              <defs>
                <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                  <path d="M0,0 L8,4 L0,8 z" fill="var(--color-muted)" />
                </marker>
                <marker
                  id="arrow-bad"
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto"
                >
                  <path d="M0,0 L8,4 L0,8 z" fill="var(--color-now)" />
                </marker>
              </defs>
              {s.data.deps.map((d) => (
                <DepPath key={d.id} d={d} s={s} rowIndex={rowIndex} x={x} bad={p.violatedDeps.has(d.id)} />
              ))}
              {routineLinks.map((l) => (
                <path
                  key={l.key}
                  d={depGeometry(l.type, x(l.x1), l.y1, x(l.x2), l.y2)}
                  fill="none"
                  stroke={l.bad ? "var(--color-now)" : "var(--color-muted)"}
                  strokeWidth={1.5}
                  strokeDasharray={l.type === "FS" ? undefined : "4 3"}
                  markerEnd={l.bad ? "url(#arrow-bad)" : "url(#arrow)"}
                >
                  <title>{l.bad ? "This day breaks the link" : "Link, on each day"}</title>
                </path>
              ))}
              {drag?.kind === "link" &&
                (() => {
                  const i = rowIndex.get(drag.id);
                  const tt = s.result?.times.get(drag.id);
                  if (i == null || !tt) return null;
                  return (
                    <line
                      x1={x(tt.end)}
                      y1={i * ROW_H + ROW_H / 2}
                      x2={drag.px}
                      y2={drag.py}
                      stroke="var(--color-accent)"
                      strokeWidth={2}
                      strokeDasharray="4 3"
                    />
                  );
                })()}
            </svg>

            {nowX != null && (
              <>
                <div className="absolute top-0 bottom-0 z-10 w-0.5 bg-now" style={{ left: nowX }} />
                <div
                  className="absolute top-0 z-10 -translate-x-1/2 rounded-sm bg-now px-1 text-[10px] font-semibold text-white"
                  style={{ left: nowX }}
                >
                  {fmtClock(p.now, tz)}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
      <ZoomControl px={px} onZoom={zoomTo} />
      <Minimap scrollRef={scrollRef} bars={overviewBars} rows={s.rows.length} lo={lo} px={px} />
    </div>
  );
}

/** Bottom left inside the timeline: − / slider / + (Ctrl/⌘+wheel and + − do the same). */
function ZoomControl({ px, onZoom }: { px: number; onZoom: (px: number) => void }) {
  const lo = Math.log(PX_MIN);
  const hi = Math.log(PX_MAX);
  const btn =
    "flex h-6 w-6 items-center justify-center rounded-full text-muted transition-colors hover:bg-chip hover:text-ink";
  return (
    <fieldset aria-label="Zoom" className="absolute bottom-4 left-3 z-10 flex items-center gap-1.5 px-1 py-0.5">
      <button
        type="button"
        aria-label="Zoom out"
        title="Zoom out (−, Ctrl/⌘ + wheel)"
        onClick={() => onZoom(px / 1.5)}
        className={btn}
      >
        <Minus size={14} aria-hidden />
      </button>
      <input
        type="range"
        aria-label="Zoom level"
        min={0}
        max={1000}
        value={Math.round(((Math.log(px) - lo) / (hi - lo)) * 1000)}
        onChange={(e) => onZoom(Math.exp(lo + (Number(e.target.value) / 1000) * (hi - lo)))}
        className="kedo-zoom w-24"
      />
      <button
        type="button"
        aria-label="Zoom in"
        title="Zoom in (+, Ctrl/⌘ + wheel)"
        onClick={() => onZoom(px * 1.5)}
        className={btn}
      >
        <Plus size={14} aria-hidden />
      </button>
    </fieldset>
  );
}

/**
 * A routine's row, or a part's row: that template task's bar on each day in view
 * (computed or stored). Done days are faded, stored (touched) days have a dot.
 * Click a bar to open that day's task.
 */
function RoutineRow(props: {
  template: Task;
  days: Day[];
  parts: readonly Task[];
  tz: string;
  top: number;
  x: (t: number) => number;
  person?: Person;
  selectedId: string | null;
}) {
  const { template, top, x, tz } = props;
  const color = props.person?.color ?? "var(--color-faint)";
  return (
    <div className="absolute" style={{ top, height: ROW_H, left: 0, right: 0 }} data-routine={template.name}>
      {props.days.map((d) => {
        const t = dayTaskFor(d, template.id, props.parts);
        const tt = t ? d.times.get(t.id) : undefined;
        if (!t || !tt) return null;
        const done = t.doneAt != null;
        const w = Math.max(x(tt.end) - x(tt.start), 4);
        const ticked = t.checklist.filter((c) => c.done).length;
        return (
          <button
            key={`${d.date}`}
            type="button"
            data-day={d.date}
            aria-label={`${template.name}, ${fmtDay(tt.start, tz)}`}
            title={`${fmtDay(tt.start, tz)} ${fmtWhen(tt.start, tz, tt.start)}–${fmtWhen(tt.end, tz, tt.start)}${t.checklist.length ? ` · ☑ ${ticked}/${t.checklist.length}` : ""}${done ? " · done" : ""}${d.stored ? " · changed or ticked" : ""}\nClick to open this day`}
            data-drag=""
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => useUi.getState().select(t.id)}
            onDoubleClick={() => useUi.getState().open(t.id)}
            onContextMenu={(e) => {
              useUi.getState().select(t.id);
              openTaskMenu(e, { id: t.id, name: t.name, start: tt.start, end: tt.end, tz, where: "calendar" });
            }}
            className="absolute top-2 h-[18px] rounded-sm"
            style={{
              left: x(tt.start),
              width: w,
              background: color,
              opacity: done ? 0.35 : 1,
              outline: props.selectedId === t.id ? "2px solid var(--color-ink)" : undefined,
              outlineOffset: 1,
            }}
          >
            {d.stored && <span className="absolute -top-1 -right-1 h-1.5 w-1.5 rounded-full bg-ink" />}
          </button>
        );
      })}
    </div>
  );
}

function Bar(props: {
  r: Row;
  top: number;
  left: number;
  w: number;
  person?: Person;
  /** Minutes the bar spans (a group's label shows it). */
  spanMin: number;
  /** Everyone on the task (the lead first); several → one band each. */
  team: Person[];
  selected: boolean;
  critical: boolean;
  overlaps: { left: number; w: number }[];
  actuals: { left: number; w: number; running: boolean }[];
  onPointerDown: (e: RPointerEvent, id: string, kind: Drag["kind"]) => void;
  onMenu: (e: React.MouseEvent) => void;
}) {
  const { r, top, left, w } = props;
  const t = r.task;
  const label = r.summary
    ? ""
    : `${t.name}${props.team.length ? ` · ${props.team.map((x) => x.name).join(", ")}` : ""}`;
  const done = t.doneAt != null;

  if (t.kind === "milestone" && !r.summary) {
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: right-click menu; the same actions are in the details panel
      <div className="absolute" style={{ top, height: ROW_H, left: 0, right: 0 }} onContextMenu={props.onMenu}>
        <button
          type="button"
          aria-label={t.name}
          data-drag=""
          onPointerDown={(e) => props.onPointerDown(e, t.id, "move")}
          className="absolute top-[11px] h-3.5 w-3.5 -translate-x-1/2 rotate-45 cursor-grab bg-ink"
          style={{ left, outline: props.selected ? "2px solid var(--color-accent)" : undefined, outlineOffset: 2 }}
        />
        <span className="absolute top-[9px] text-xs whitespace-nowrap" style={{ left: left + 14 }}>
          {t.name}
        </span>
        <LinkHandle left={left + 8} id={t.id} onPointerDown={props.onPointerDown} />
      </div>
    );
  }

  if (r.summary) {
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: right-click menu; the same actions are in the details panel
      <div className="absolute" style={{ top, height: ROW_H, left: 0, right: 0 }} onContextMenu={props.onMenu}>
        <div className="absolute top-[14px] h-2 rounded-sm bg-tip" style={{ left, width: Math.max(w, 2) }} />
        <div className="absolute top-[14px] h-3.5 w-1.5 bg-tip" style={{ left }} />
        <div className="absolute top-[14px] h-3.5 w-1.5 bg-tip" style={{ left: left + Math.max(w, 2) - 6 }} />
        {/* A click selects the group, as on its row (its times come from its subtasks: nothing to drag). */}
        <div
          aria-hidden="true"
          title={`${t.name}: its times come from its subtasks`}
          data-group-bar=""
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            useUi.getState().select(t.id);
          }}
          className="absolute top-2 h-[22px] cursor-pointer rounded-sm"
          style={{
            left: left - 2,
            width: Math.max(w, 2) + 4,
            outline: props.selected ? "2px solid var(--color-ink)" : undefined,
            outlineOffset: 1,
          }}
        />
        <LinkHandle left={left + Math.max(w, 2) + 4} id={t.id} onPointerDown={props.onPointerDown} />
        <span
          className="pointer-events-none absolute top-[9px] text-xs font-semibold whitespace-nowrap"
          style={{ left: left + Math.max(w, 2) + 14 }}
        >
          {t.name} <span className="font-normal text-muted">· {fmtDur(props.spanMin)}</span>
        </span>
      </div>
    );
  }

  const color = props.person?.color ?? "var(--color-faint)";
  const unscheduled = isUnscheduled(t);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right-click menu; the same actions are in the details panel
    <div className="absolute" style={{ top, height: ROW_H, left: 0, right: 0 }} onContextMenu={props.onMenu}>
      {props.overlaps.map((o) => (
        <div
          key={o.left}
          className="absolute top-[3px] h-1 rounded-sm bg-warn-fg/60"
          style={{ left: o.left, width: Math.max(o.w, 2) }}
          title="Same person, same time"
        />
      ))}
      {props.actuals.map((a) => (
        <div
          key={a.left}
          className={cn("absolute top-[29px] h-[3px] rounded-sm bg-ink", a.running && "animate-pulse")}
          style={{ left: a.left, width: Math.max(a.w, 2) }}
          title={a.running ? "Timer running" : "Actual (logged) time"}
        />
      ))}
      <div
        aria-hidden="true"
        title={
          unscheduled ? "Not scheduled yet (Inbox): drag to give it a start" : "Drag to move (makes the task manual)"
        }
        data-drag=""
        onPointerDown={(e) => props.onPointerDown(e, t.id, "move")}
        className="absolute top-2 h-[18px] cursor-grab rounded active:cursor-grabbing"
        style={{
          left,
          width: Math.max(w, 3),
          // Unscheduled or skipped: hollow. Optional: lighter, dashed edge.
          backgroundColor:
            unscheduled || t.skipped
              ? "var(--color-panel)"
              : t.optional
                ? `color-mix(in srgb, ${color} 60%, transparent)`
                : color,
          border: unscheduled || t.optional ? `1.5px dashed ${color}` : undefined,
          opacity: done || t.skipped ? 0.5 : 1,
          // Manual: hatched. Several people: one horizontal band in each one's colour.
          backgroundImage:
            [
              t.mode === "manual" && t.pinnedStart != null
                ? "repeating-linear-gradient(135deg, rgba(255,255,255,.3) 0 4px, transparent 4px 8px)"
                : "",
              props.team.length > 1 && !unscheduled && !t.skipped
                ? `linear-gradient(to bottom, ${props.team
                    .map(
                      (x, k, all) =>
                        `${x.color}${t.optional ? "99" : ""} ${(k / all.length) * 100}% ${((k + 1) / all.length) * 100}%`,
                    )
                    .join(", ")})`
                : "",
            ]
              .filter(Boolean)
              .join(", ") || undefined,
          outline: props.selected
            ? "2px solid var(--color-ink)"
            : props.critical
              ? "2px solid var(--color-now)"
              : undefined,
          outlineOffset: 1,
        }}
      >
        <div
          aria-hidden="true"
          title="Drag to change duration"
          data-drag=""
          onPointerDown={(e) => props.onPointerDown(e, t.id, "resize")}
          className="absolute top-0 right-0 h-full w-2 cursor-ew-resize"
        />
      </div>
      <LinkHandle left={left + Math.max(w, 3) + 3} id={t.id} onPointerDown={props.onPointerDown} />
      <span
        className="pointer-events-none absolute top-[9px] text-xs whitespace-nowrap"
        style={{ left: left + Math.max(w, 3) + 14 }}
      >
        {label}
        {done ? " ✓" : ""}
      </span>
    </div>
  );
}

function LinkHandle(props: {
  left: number;
  id: string;
  onPointerDown: (e: RPointerEvent, id: string, kind: Drag["kind"]) => void;
}) {
  return (
    <div
      aria-hidden="true"
      title="Drag onto another task to link it (finish → start)"
      data-drag=""
      onPointerDown={(e) => props.onPointerDown(e, props.id, "link")}
      className="absolute top-[13px] h-2.5 w-2.5 cursor-crosshair rounded-full border-2 border-accent bg-panel opacity-0 hover:opacity-100 [div:hover>&]:opacity-100"
      style={{ left: props.left }}
    />
  );
}

/** The elbow path of a link arrow from (x1, y1) to (x2, y2). */
function depGeometry(type: Dependency["type"], x1: number, y1: number, x2: number, y2: number): string {
  const mid = y2 + (y2 > y1 ? -ROW_H / 2 : ROW_H / 2);
  if (type === "FS" || type === "SS")
    return x2 - 10 >= x1 + 6
      ? `M${x1},${y1} H${x2 - 10} V${y2} H${x2}`
      : `M${x1},${y1} H${x1 + 8} V${mid} H${x2 - 10} V${y2} H${x2}`;
  const xr = Math.max(x1, x2) + 10;
  return `M${x1},${y1} H${xr} V${y2} H${x2}`;
}

function DepPath(props: {
  d: Dependency;
  s: Scheduled;
  rowIndex: Map<string, number>;
  x: (t: number) => number;
  bad: boolean;
}) {
  const { d, s, rowIndex, x } = props;
  const pi = rowIndex.get(d.predId);
  const si = rowIndex.get(d.succId);
  const pt = s.result?.times.get(d.predId);
  const st = s.result?.times.get(d.succId);
  if (pi == null || si == null || !pt || !st) return null;
  const fromEnd = d.type === "FS" || d.type === "FF";
  const toStart = d.type === "FS" || d.type === "SS";
  // A milestone's diamond (a 14px square turned 45°, centred on its time): links
  // leave and arrive at its right and left points, not its centre.
  const tip = (id: string) => {
    const t = s.byId.get(id);
    return t?.kind === "milestone" && !s.data.tasks.some((c) => c.parentId === id) ? MILESTONE_TIP : 0;
  };
  const x1 = x(fromEnd ? pt.end : pt.start) + (fromEnd ? tip(d.predId) : -tip(d.predId));
  const x2 = x(toStart ? st.start : st.end) + (toStart ? -tip(d.succId) : tip(d.succId));
  const y1 = pi * ROW_H + ROW_H / 2;
  const y2 = si * ROW_H + ROW_H / 2;
  return (
    <path
      d={depGeometry(d.type, x1, y1, x2, y2)}
      fill="none"
      stroke={props.bad ? "var(--color-now)" : "var(--color-muted)"}
      strokeWidth={1.5}
      strokeDasharray={d.type === "FS" ? undefined : "4 3"}
      markerEnd={props.bad ? "url(#arrow-bad)" : "url(#arrow)"}
    />
  );
}
