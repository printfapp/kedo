// A date-and-time picker in a small popover: date, time, quick choices, or typed
// text ("sat 9:00"), with a preview, in the project's time zone. Used for the
// project start and a task's Start / End (Gantt list and details panel).
import { localParts, parseLocal, parseQuickAdd, resolveAt, startOfLocalDay, zonedEpoch } from "@kedo/core";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { fmtDay, fmtWhen } from "@/lib/format";
import { nextDay } from "@/lib/timescale";
import { cn } from "@/lib/utils";

const pad = (n: number) => String(n).padStart(2, "0");
const dateOf = (t: number, tz: string) => {
  const p = localParts(t, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
};
const timeOf = (t: number, tz: string) => {
  const p = localParts(t, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
};

export interface WhenButtonProps {
  /** Current value; null shows `empty`. */
  value: number | null;
  tz: string;
  /** Popover heading, e.g. "Project starts", "Start". */
  title: string;
  /** Name of the popover (and prefix of its fields' labels), e.g. "Project start". */
  name: string;
  /** What the button shows. */
  children: ReactNode;
  onSet: (t: number) => void;
  /** Typed text, resolved like the rest of the app (relative to the task). Default: relative to now. */
  parseText?: (v: string) => number | null;
  /** Where the fields start when there's no value. */
  fallback?: number;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  buttonTitle?: string;
  /** Extra line under the preview, e.g. "Sets a fixed start (the task becomes manual)". */
  note?: string;
  /** More controls under the preview, given the time picked so far (e.g. move options). */
  extra?: (picked: number | null) => ReactNode;
}

export function WhenButton(p: WhenButtonProps) {
  const btn = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  if (p.disabled)
    return (
      <span className={cn("truncate", p.className)} title={p.buttonTitle}>
        {p.children}
      </span>
    );
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={p.className}
        aria-label={p.ariaLabel}
        aria-expanded={!!at}
        title={p.buttonTitle}
        onMouseDown={(e) => at && e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          if (at) return setAt(null);
          const r = btn.current?.getBoundingClientRect();
          if (!r) return;
          const y = r.bottom + 6 + 330 > window.innerHeight ? Math.max(8, r.top - 336) : r.bottom + 6;
          setAt({ x: Math.max(8, Math.min(r.left, window.innerWidth - 330)), y });
        }}
      >
        {p.children}
      </button>
      {at && <WhenPopover {...p} at={at} anchor={btn} onClose={() => setAt(null)} />}
    </>
  );
}

function WhenPopover(
  p: WhenButtonProps & {
    at: { x: number; y: number };
    anchor: React.RefObject<HTMLButtonElement | null>;
    onClose: () => void;
  },
) {
  const { tz, onClose, anchor } = p;
  const box = useRef<HTMLDivElement>(null);
  const start = p.value ?? p.fallback ?? Math.ceil(Date.now() / 60000 / 60) * 60;
  const [date, setDate] = useState(dateOf(start, tz));
  const [time, setTime] = useState(timeOf(start, tz));
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const outside = (e: MouseEvent) =>
      !box.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node) && onClose();
    window.addEventListener("mousedown", outside);
    box.current?.querySelector<HTMLInputElement>("input[type=time]")?.focus();
    return () => window.removeEventListener("mousedown", outside);
  }, [onClose, anchor]);

  const fromFields = () => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    const h = /^(\d{1,2}):(\d{2})$/.exec(time || "00:00");
    if (!m || !h) return null;
    return zonedEpoch(Number(m[1]), Number(m[2]), Number(m[3]), Number(h[1]), Number(h[2]), tz);
  };
  const fromText = (v: string) =>
    parseLocal(v, tz) ??
    p.parseText?.(v) ??
    (() => {
      const q = parseQuickAdd(`x !${v}`).at;
      return q ? resolveAt(q, Math.floor(Date.now() / 60000), tz).start : null;
    })();
  const result = () => (text.trim() ? fromText(text.trim()) : fromFields());
  const apply = () => {
    const t = result();
    if (t == null) return setError(text.trim() ? `Can't read “${text.trim()}”.` : "Pick a date and a time.");
    if (t !== p.value) p.onSet(t);
    onClose();
  };
  const pick = (t: number) => {
    setDate(dateOf(t, tz));
    setTime(timeOf(t, tz));
    setText("");
    setError(null);
  };
  const now = Math.floor(Date.now() / 60000);
  const today = startOfLocalDay(now, tz);
  const nextMonday = (() => {
    let d = nextDay(today, tz);
    while (localParts(d, tz).weekday !== 1) d = nextDay(d, tz);
    return d;
  })();
  const quick: [string, number][] = [
    ["Now", Math.ceil(now / 5) * 5],
    ["Next hour", Math.ceil((now + 1) / 60) * 60],
    ["Today 09:00", today + 540],
    ["Tomorrow 09:00", nextDay(today, tz) + 540],
    ["Next Mon 09:00", nextMonday + 540],
  ];
  const field = "h-8 rounded-md border border-field bg-panel px-2 tabular-nums";
  const preview = result();

  return (
    <div
      ref={box}
      role="dialog"
      aria-label={p.name}
      style={{ left: p.at.x, top: p.at.y }}
      className="fixed z-50 flex w-[320px] flex-col gap-2.5 rounded-lg border border-line bg-panel p-3 text-[13px] font-normal whitespace-normal text-ink shadow-lg"
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
        if (e.key === "Enter" && !(e.target as HTMLElement).closest("button")) {
          e.preventDefault();
          apply();
        }
      }}
    >
      <div className="text-[11px] font-semibold tracking-wide text-muted uppercase">{p.title}</div>
      <div className="flex gap-2">
        <input
          type="date"
          aria-label={`${p.name} date`}
          value={date}
          onChange={(e) => {
            setDate(e.target.value);
            setText("");
          }}
          className={`${field} flex-1`}
        />
        <input
          type="time"
          aria-label={`${p.name} time`}
          value={time}
          onChange={(e) => {
            setTime(e.target.value);
            setText("");
          }}
          className={`${field} w-[96px]`}
        />
      </div>
      <div className="flex flex-wrap gap-1">
        {quick.map(([label, t]) => (
          <button
            key={label}
            type="button"
            onClick={() => pick(t)}
            className="rounded-full bg-chip px-2 py-0.5 text-xs text-muted hover:bg-accent-soft hover:text-ink"
          >
            {label}
          </button>
        ))}
      </div>
      <input
        aria-label={`${p.name} as text`}
        placeholder="or type: 2026-12-12 09:00, sat 9:00, 14:30"
        value={text}
        onChange={(e) => setText(e.target.value)}
        className={field}
      />
      <div className="text-xs text-muted">
        {preview == null ? "—" : `${fmtDay(preview, tz)} ${fmtWhen(preview, tz, preview)} · ${tz}`}
        {p.note && <div>{p.note}</div>}
      </div>
      {p.extra?.(preview)}
      {error && (
        <div role="alert" className="text-xs text-warn-fg">
          {error}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" onClick={apply}>
          Set
        </Button>
      </div>
    </div>
  );
}
