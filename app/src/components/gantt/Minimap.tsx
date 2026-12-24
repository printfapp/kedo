// The timeline's overview: a small map button in
// the top-right corner that opens the whole plan as small bars, with a box for
// what's in view; click or drag in it to move there, through time and up / down
// the rows. Collapsed by default (open or closed is remembered), so it doesn't
// cover bars in a narrow timeline. Edge markers
// ("◀ 3", "3 ▶") count the bars out of view to either side and jump to the
// nearest. It listens to the timeline's scroll itself, so the chart doesn't
// re-render while scrolling.
import { Map as MapIcon, Minimize2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useUi } from "@/lib/store";
import { HEADER_H, ROW_H } from "./TaskGrid";

const W = 200;
const H = 64;

export interface MinimapBar {
  row: number;
  start: number;
  end: number;
}

export function Minimap(p: {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  bars: MinimapBar[];
  rows: number;
  /** The chart's time at x = 0, and its zoom (px per minute). */
  lo: number;
  px: number;
}) {
  const { scrollRef, bars, rows, lo, px } = p;
  const open = useUi((u) => u.showOverview);
  // What's in view, followed from the timeline's own scroll events.
  const [view, setView] = useState({ from: 0, to: 0, top: 0, bottom: 0 });
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const read = () =>
      setView({
        from: lo + el.scrollLeft / px,
        to: lo + (el.scrollLeft + el.clientWidth) / px,
        top: el.scrollTop / ROW_H,
        bottom: (el.scrollTop + el.clientHeight - HEADER_H) / ROW_H,
      });
    read();
    el.addEventListener("scroll", read, { passive: true });
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", read);
      ro.disconnect();
    };
  }, [scrollRef, lo, px]);

  // The overview's time span: every bar and what's in view, with a margin.
  const span = useMemo(() => {
    let a = view.from;
    let b = view.to;
    for (const x of bars) {
      a = Math.min(a, x.start);
      b = Math.max(b, x.end);
    }
    const pad = (b - a) * 0.04 || 60;
    return { a: a - pad, b: b + pad };
  }, [bars, view.from, view.to]);
  const n = Math.max(rows, Math.ceil(view.bottom), 1);
  const xOf = (t: number) => ((t - span.a) / (span.b - span.a)) * W;
  const yOf = (r: number) => (r / n) * H;

  const box = useRef<SVGSVGElement>(null);
  /** Centre the timeline on the overview point under the pointer. */
  const goTo = (clientX: number, clientY: number) => {
    const el = scrollRef.current;
    const r = box.current?.getBoundingClientRect();
    if (!el || !r) return;
    const t = span.a + ((clientX - r.left) / r.width) * (span.b - span.a);
    const row = ((clientY - r.top) / r.height) * n;
    el.scrollLeft = (t - lo) * px - el.clientWidth / 2;
    el.scrollTop = row * ROW_H - (el.clientHeight - HEADER_H) / 2;
  };

  const before = bars.filter((b) => b.end < view.from);
  const after = bars.filter((b) => b.start > view.to);
  const jump = (side: "before" | "after") => {
    const el = scrollRef.current;
    if (!el) return;
    const list = side === "before" ? before : after;
    const near = side === "before" ? Math.max(...list.map((b) => b.end)) : Math.min(...list.map((b) => b.start));
    const target = list.find((b) => (side === "before" ? b.end === near : b.start === near));
    el.scrollLeft =
      side === "before" ? (near - lo) * px - el.clientWidth * 0.75 : (near - lo) * px - el.clientWidth * 0.25;
    if (target) el.scrollTop = Math.max(0, target.row * ROW_H - (el.clientHeight - HEADER_H) / 3);
  };
  const marker =
    "absolute z-10 rounded-full bg-panel/90 px-2 py-0.5 text-[11px] text-muted shadow-sm ring-1 ring-line hover:text-ink";

  const toggle = (v: boolean) => useUi.getState().set({ showOverview: v });
  const corner = HEADER_H + 8;
  return (
    <>
      {!open && (
        <button
          type="button"
          aria-label="Show the overview"
          title="Overview of the whole plan"
          onClick={() => toggle(true)}
          className="absolute right-3 z-10 flex h-7 w-7 items-center justify-center rounded-md bg-panel/90 text-muted shadow-sm ring-1 ring-line hover:text-ink"
          style={{ top: corner }}
        >
          <MapIcon size={15} aria-hidden />
        </button>
      )}
      {open && (
        <button
          type="button"
          aria-label="Hide the overview"
          title="Collapse the overview"
          onClick={() => toggle(false)}
          className="absolute right-4 z-20 flex h-5 w-5 items-center justify-center rounded text-muted hover:bg-chip hover:text-ink"
          style={{ top: corner + 2 }}
        >
          <Minimize2 size={12} aria-hidden />
        </button>
      )}
      {open && (
        <svg
          ref={box}
          role="img"
          aria-label="Overview of the plan: click or drag to move there"
          width={W}
          height={H}
          className="absolute right-3 z-10 cursor-pointer rounded-md bg-panel/85 shadow-sm ring-1 ring-line"
          style={{ top: HEADER_H + 8 }}
          onPointerDown={(e) => {
            // The left button only: right and middle drags still pan the timeline.
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            (e.currentTarget as Element).setPointerCapture(e.pointerId);
            goTo(e.clientX, e.clientY);
          }}
          // Over the overview the wheel still scrolls the timeline.
          onWheel={(e) => {
            const el = scrollRef.current;
            if (!el) return;
            el.scrollTop += e.deltaY;
            el.scrollLeft += e.deltaX;
          }}
          onPointerMove={(e) => {
            if (e.buttons & 1) goTo(e.clientX, e.clientY);
          }}
        >
          {bars.map((b) => (
            <rect
              key={`${b.row}:${b.start}`}
              x={xOf(b.start)}
              y={yOf(b.row) + 0.5}
              width={Math.max(xOf(b.end) - xOf(b.start), 1.5)}
              height={Math.max(H / n - 1, 1)}
              fill="var(--color-faint)"
            />
          ))}
          <rect
            data-testid="overview-view"
            x={xOf(view.from)}
            y={yOf(view.top)}
            width={Math.max(xOf(view.to) - xOf(view.from), 3)}
            height={Math.max(yOf(view.bottom) - yOf(view.top), 3)}
            fill="color-mix(in srgb, var(--color-accent) 10%, transparent)"
            stroke="var(--color-accent)"
            strokeWidth={1.25}
          />
        </svg>
      )}
      {before.length > 0 && (
        <button
          type="button"
          title="Bars before what's in view: go to the nearest"
          onClick={() => jump("before")}
          className={`${marker} left-3`}
          style={{ top: corner }}
        >
          ◀ {before.length}
        </button>
      )}
      {after.length > 0 && (
        <button
          type="button"
          title="Bars after what's in view: go to the nearest"
          onClick={() => jump("after")}
          className={`${marker} right-3`}
          // Below the map button, or below the open overview.
          style={{ top: corner + (open ? H + 8 : 36) }}
        >
          {after.length} ▶
        </button>
      )}
    </>
  );
}
