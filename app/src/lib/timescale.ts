// The Gantt timescale: which units to label and draw for a given zoom
// (pixels per minute), their ticks in the project's time zone, and the
// periods the timeline can be fitted to (a day, a week, a month).
import { localParts, startOfLocalDay, zonedEpoch } from "@kedo/core";

export type Fit = "day" | "week" | "month" | "all";
export const FITS: { id: Fit; label: string; key: string; title: string }[] = [
  { id: "day", label: "Day", key: "D", title: "Fit one day (D)" },
  { id: "week", label: "Week", key: "W", title: "Fit one week (W)" },
  { id: "month", label: "Month", key: "M", title: "Fit one month (M)" },
  { id: "all", label: "All", key: "", title: "Fit the whole plan" },
];

/** Closest and farthest zoom: 5 minutes ≈ 40px, a year ≈ 260px. */
export const PX_MAX = 8;
export const PX_MIN = 0.0005;
export const clampPx = (px: number) => Math.min(PX_MAX, Math.max(PX_MIN, px));

export type Unit =
  | { kind: "min"; n: number } // n divides a day: 5, 15, 30, 60, 180, 360, 720
  | { kind: "day" }
  | { kind: "week" }
  | { kind: "month"; n: number } // 1 or 3 (quarter)
  | { kind: "year" };

/** Finest to coarsest, with an average length in minutes. */
const LADDER: { u: Unit; len: number }[] = [
  ...[5, 15, 30, 60, 180, 360, 720].map((n) => ({ u: { kind: "min", n } as Unit, len: n })),
  { u: { kind: "day" }, len: 1440 },
  { u: { kind: "week" }, len: 10080 },
  { u: { kind: "month", n: 1 }, len: 43830 },
  { u: { kind: "month", n: 3 }, len: 131490 },
  { u: { kind: "year" }, len: 525960 },
];

/** Room a label needs, in px. Hours are labelled "09" when tight. */
function labelRoom(u: Unit): number {
  if (u.kind === "min") return u.n % 60 === 0 ? 22 : 40;
  if (u.kind === "day") return 18;
  if (u.kind === "week") return 40;
  if (u.kind === "month") return 30;
  return 36;
}

export interface Scale {
  /** Labelled on the header's lower row, with a line through the rows. */
  label: Unit;
  /** Header's upper row, with a darker line through the rows. Null at the coarsest zoom. */
  top: Unit | null;
  /** Unlabelled faint lines between the labels; null when they'd be too dense. */
  minor: Unit | null;
  /** Drags move by this many minutes. */
  snap: number;
}

export function scaleFor(px: number): Scale {
  // 12-hour labels read badly; prefer labelling days.
  const labels = LADDER.filter((l) => !(l.u.kind === "min" && l.u.n === 720));
  const li = labels.findIndex((l) => l.len * px >= labelRoom(l.u));
  const label: Unit = labels[li]?.u ?? { kind: "year" };
  const top: Unit | null =
    label.kind === "min"
      ? { kind: "day" }
      : label.kind === "day" || label.kind === "week"
        ? { kind: "month", n: 1 }
        : label.kind === "month"
          ? { kind: "year" }
          : null;
  const labelLen = LADDER.find((l) => same(l.u, label))?.len ?? 1440;
  const minor =
    LADDER.find((l) => l.len < labelLen && l.len * px >= 12 && labelLen % l.len === 0 && l.u.kind === "min")?.u ??
    (label.kind === "week" || label.kind === "month" ? (1440 * px >= 6 ? { kind: "day" as const } : null) : null);
  const snap = [1, 5, 15, 30, 60, 180, 360, 720, 1440].find((m) => m * px >= 8) ?? 1440;
  return { label, top, minor, snap };
}

const same = (a: Unit, b: Unit) => JSON.stringify(a) === JSON.stringify(b);

/** Start of the next local day (safe across DST changes). */
export const nextDay = (dayStart: number, tz: string) => startOfLocalDay(dayStart + 1620, tz);

export const mondayOf = (t: number, tz: string) => {
  let d = startOfLocalDay(t, tz);
  const back = (localParts(d, tz).weekday + 6) % 7;
  for (let i = 0; i < back; i++) d = startOfLocalDay(d - 60, tz);
  return d;
};

function monthStart(t: number, tz: string, n = 1): number {
  const p = localParts(t, tz);
  return zonedEpoch(p.year, p.month - ((p.month - 1) % n), 1, 0, 0, tz);
}
function addMonths(start: number, k: number, tz: string): number {
  const p = localParts(start, tz);
  return zonedEpoch(p.year, p.month + k, 1, 0, 0, tz);
}

/** Start of the unit containing `t`. */
export function unitStart(u: Unit, t: number, tz: string): number {
  switch (u.kind) {
    case "min": {
      const d = startOfLocalDay(t, tz);
      return d + Math.floor((t - d) / u.n) * u.n;
    }
    case "day":
      return startOfLocalDay(t, tz);
    case "week":
      return mondayOf(t, tz);
    case "month":
      return monthStart(t, tz, u.n);
    case "year":
      return zonedEpoch(localParts(t, tz).year, 1, 1, 0, 0, tz);
  }
}

/** Start of the unit after the one starting at `start`. */
export function unitNext(u: Unit, start: number, tz: string): number {
  switch (u.kind) {
    case "min": {
      const d = startOfLocalDay(start, tz);
      const n = start + u.n;
      return Math.min(n, nextDay(d, tz));
    }
    case "day":
      return nextDay(start, tz);
    case "week": {
      let d = start;
      for (let i = 0; i < 7; i++) d = nextDay(d, tz);
      return d;
    }
    case "month":
      return addMonths(start, u.n, tz);
    case "year":
      return addMonths(start, 12, tz);
  }
}

/** Unit starts from the one containing `from` up to `to`. Capped, so a bad zoom can't hang the page. */
export function ticks(u: Unit, from: number, to: number, tz: string): number[] {
  const out: number[] = [];
  for (let t = unitStart(u, from, tz); t <= to && out.length < 5000; t = unitNext(u, t, tz)) out.push(t);
  return out;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string, opts: Intl.DateTimeFormatOptions) {
  const k = tz + JSON.stringify(opts);
  let f = fmtCache.get(k);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", ...opts });
    fmtCache.set(k, f);
  }
  return f;
}
const date = (t: number) => new Date(t * 60000);

/** A unit's label; `room` is the px it has. */
export function unitLabel(u: Unit, t: number, tz: string, room: number): string {
  switch (u.kind) {
    case "min":
      return u.n % 60 === 0 && room < 40
        ? fmt(tz, { hour: "2-digit" }).format(date(t))
        : fmt(tz, { hour: "2-digit", minute: "2-digit" }).format(date(t));
    case "day":
      return room >= 90
        ? fmt(tz, { weekday: "short", day: "numeric", month: "short" }).format(date(t))
        : room >= 48
          ? fmt(tz, { weekday: "short", day: "numeric" }).format(date(t))
          : String(localParts(t, tz).day);
    case "week":
      return fmt(tz, { day: "numeric", month: "short" }).format(date(t));
    case "month":
      return u.n === 3
        ? `Q${Math.floor((localParts(t, tz).month - 1) / 3) + 1}`
        : fmt(tz, room >= 80 ? { month: "long", year: "numeric" } : { month: "short" }).format(date(t));
    case "year":
      return String(localParts(t, tz).year);
  }
}

/** The day, week or month containing `t`. */
export function periodAt(fit: Exclude<Fit, "all">, t: number, tz: string): { start: number; end: number } {
  const u: Unit = fit === "day" ? { kind: "day" } : fit === "week" ? { kind: "week" } : { kind: "month", n: 1 };
  const start = unitStart(u, t, tz);
  return { start, end: unitNext(u, start, tz) };
}

/** The toolbar title for what's in view. */
export function periodTitle(fit: Fit | null, from: number, to: number, tz: string): string {
  const day = (t: number) => fmt(tz, { weekday: "short", day: "numeric", month: "short" }).format(date(t));
  if (fit === "day") return day(from);
  if (fit === "month") return fmt(tz, { month: "long", year: "numeric" }).format(date(from));
  const a = fmt(tz, { day: "numeric", month: "short" }).format(date(from));
  const b = fmt(tz, { day: "numeric", month: "short" }).format(date(to - 1));
  return a === b ? day(from) : `${a} – ${b}`;
}
