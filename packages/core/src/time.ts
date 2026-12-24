// Time-zone aware conversions between epoch minutes and local wall-clock
// parts, using only Intl (no date library in core).
import type { EpochMin } from "./types";

export interface LocalParts {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      weekday: "short",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export function localParts(t: EpochMin, timeZone: string): LocalParts {
  const parts: Record<string, string> = {};
  for (const p of formatter(timeZone).formatToParts(new Date(t * 60000))) parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: WEEKDAYS.indexOf(parts.weekday ?? ""),
  };
}

/** Offset of `timeZone` from UTC at instant `t`, in minutes (e.g. +480 for Asia/Shanghai). */
export function tzOffset(t: EpochMin, timeZone: string): number {
  const p = localParts(t, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / 60000 - t;
}

/**
 * The instant at which the wall clock in `timeZone` reads the given time.
 * Wall times skipped by a DST jump resolve forward; repeated ones pick the first.
 */
export function zonedEpoch(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): EpochMin {
  const asUtc = Date.UTC(year, month - 1, day, hour, minute) / 60000;
  // The answer uses the offset in force at that instant; it is one of the
  // offsets around the wall time. Try both and keep those that round-trip.
  const off1 = tzOffset(asUtc, timeZone);
  const off2 = tzOffset(asUtc - off1, timeZone);
  const fits = [off1, off2].filter((off) => tzOffset(asUtc - off, timeZone) === off);
  if (fits.length > 0) return asUtc - Math.max(...fits); // repeated hour: earlier instant
  // Skipped by a DST jump: apply the pre-jump (smaller) offset, landing after the jump.
  return asUtc - Math.min(off1, off2);
}

/** Start of the local day containing `t`. */
export function startOfLocalDay(t: EpochMin, timeZone: string): EpochMin {
  const p = localParts(t, timeZone);
  return zonedEpoch(p.year, p.month, p.day, 0, 0, timeZone);
}

/** "9:30", "09:30", "14:00" → minutes after midnight; null if not a clock time. */
export function parseClock(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

export function formatClock(t: EpochMin, timeZone: string): string {
  const p = localParts(t, timeZone);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** "2026-12-12 09:30" in `timeZone`. */
export function formatLocal(t: EpochMin, timeZone: string): string {
  const p = localParts(t, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** Parses "2026-12-12 09:30" / "2026-12-12T09:30" / "2026-12-12" as wall time in `timeZone`. */
export function parseLocal(text: string, timeZone: string): EpochMin | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?$/.exec(text.trim());
  if (!m) return null;
  return zonedEpoch(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), timeZone);
}
