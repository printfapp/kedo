// Display formatting in the project's time zone.
import { formatDuration, localParts } from "@kedo/core";

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const k = tz + JSON.stringify(opts);
  let f = fmtCache.get(k);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", ...opts });
    fmtCache.set(k, f);
  }
  return f;
}

const d = (t: number) => new Date(t * 60000);
const sameDay = (a: number, b: number, tz: string) => {
  const x = localParts(a, tz);
  const y = localParts(b, tz);
  return x.year === y.year && x.month === y.month && x.day === y.day;
};

/** "09:30" on the reference day, else "Sun 13 09:30" (or with month when far). */
export function fmtWhen(t: number | null, tz: string, ref: number): string {
  if (t == null) return "";
  if (sameDay(t, ref, tz)) return fmt(tz, { hour: "2-digit", minute: "2-digit" }).format(d(t));
  if (Math.abs(t - ref) < 6 * 1440)
    return fmt(tz, { weekday: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(d(t));
  return fmt(tz, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d(t));
}

export const fmtDay = (t: number, tz: string) =>
  fmt(tz, { weekday: "short", day: "numeric", month: "short" }).format(d(t));
export const fmtClock = (t: number, tz: string) => fmt(tz, { hour: "2-digit", minute: "2-digit" }).format(d(t));
export const fmtDayShort = (t: number, tz: string) => fmt(tz, { weekday: "short", day: "numeric" }).format(d(t));
export const fmtDate = (t: number, tz: string) => fmt(tz, { day: "numeric", month: "short" }).format(d(t));

export const fmtDur = (m: number) => formatDuration(m);
