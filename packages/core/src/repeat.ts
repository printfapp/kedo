// Routines: repeat rules and the occurrences they generate.
//
// A task with a `repeat` rule and a fixed start is a routine. Its first
// occurrence is at that start; later ones keep the same local clock time.
// Days are computed from the rule (core/routines).
import { addLocalDays, startOfLocalWeek } from "./calendar";
import { type LocalParts, localParts, startOfLocalDay, zonedEpoch } from "./time";
import type { EpochMin, Task } from "./types";

export type RepeatRule =
  | { unit: "day"; every: number }
  /** weekdays: 0 = Sunday … 6; null = the routine's own weekday. */
  | { unit: "week"; every: number; weekdays: number[] | null }
  | { unit: "month"; every: number };

const WD: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};
const WD_SHORT = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const CN_NUM: Record<string, number> = { 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/**
 * Reads a rule: daily · weekdays · weekly · monthly · every 5d / 5d / every 2 weeks ·
 * mon,wed,fri · 每天 · 工作日 · 每周 · 每月 · 每5天 · 每两周 · 每周一三五.
 */
export function parseRepeat(text: string): RepeatRule | null {
  const s = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return null;
  if (s === "daily" || s === "every day" || s === "每天" || s === "每日") return { unit: "day", every: 1 };
  if (s === "weekdays" || s === "工作日" || s === "每个工作日")
    return { unit: "week", every: 1, weekdays: [1, 2, 3, 4, 5] };
  if (s === "weekly" || s === "every week" || s === "每周" || s === "每星期")
    return { unit: "week", every: 1, weekdays: null };
  if (s === "monthly" || s === "every month" || s === "每月" || s === "每个月") return { unit: "month", every: 1 };

  const m = /^(?:every )?(\d+) ?(d|days?|w|wks?|weeks?|m|mos?|months?)$/.exec(s);
  if (m) {
    const every = Number(m[1]);
    if (every < 1 || every > 366) return null;
    const u = m[2]?.[0];
    return u === "d"
      ? { unit: "day", every }
      : u === "w"
        ? { unit: "week", every, weekdays: null }
        : { unit: "month", every };
  }
  const cn = /^每(\d+|[两二三四五六七八九十])(天|日|周|星期|个月|月)$/.exec(s);
  if (cn) {
    const every = /\d/.test(cn[1] ?? "") ? Number(cn[1]) : (CN_NUM[cn[1] ?? ""] ?? 0);
    if (every < 1) return null;
    const u = cn[2] ?? "";
    return u === "天" || u === "日"
      ? { unit: "day", every }
      : u === "周" || u === "星期"
        ? { unit: "week", every, weekdays: null }
        : { unit: "month", every };
  }
  // 每周一三五 / 每周一、三
  const cnWeek = /^每(?:周|星期)([一二三四五六日天、,]+)$/.exec(s);
  if (cnWeek) {
    const days = [...(cnWeek[1] ?? "")].filter((c) => c in WD).map((c) => WD[c] as number);
    return days.length ? { unit: "week", every: 1, weekdays: [...new Set(days)].sort() } : null;
  }
  // mon,wed,fri · mon wed · every mon,thu
  const list = s
    .replace(/^every /, "")
    .split(/[ ,、]+/)
    .filter(Boolean);
  if (list.length && list.every((w) => w in WD && !/^[一-鿿]$/.test(w))) {
    return { unit: "week", every: 1, weekdays: [...new Set(list.map((w) => WD[w] as number))].sort() };
  }
  return null;
}

/** Canonical text: daily · weekdays · weekly · monthly · every 5d · every 2w · every 3m · mon,wed. */
export function formatRepeat(r: RepeatRule): string {
  if (r.unit === "day") return r.every === 1 ? "daily" : `every ${r.every}d`;
  if (r.unit === "month") return r.every === 1 ? "monthly" : `every ${r.every}m`;
  if (r.weekdays) {
    const days = r.weekdays.join(",");
    const list = r.weekdays.map((d) => WD_SHORT[d]).join(",");
    const base = days === "1,2,3,4,5" ? "weekdays" : list;
    return r.every === 1 ? base : `every ${r.every}w ${list}`;
  }
  return r.every === 1 ? "weekly" : `every ${r.every}w`;
}

/** Plain-English description for the UI, e.g. "every 5 days at 09:00". */
export function describeRepeat(r: RepeatRule): string {
  const plural = (n: number, w: string) => (n === 1 ? w : `${n} ${w}s`);
  if (r.unit === "day") return r.every === 1 ? "every day" : `every ${plural(r.every, "day")}`;
  if (r.unit === "month") return r.every === 1 ? "every month" : `every ${plural(r.every, "month")}`;
  const names = r.weekdays?.map((d) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d]).join(", ");
  const base = r.every === 1 ? "every week" : `every ${plural(r.every, "week")}`;
  return names
    ? names === "Mon, Tue, Wed, Thu, Fri" && r.every === 1
      ? "every weekday"
      : `${base} on ${names}`
    : base;
}

const daysBetween = (a: EpochMin, b: EpochMin) => Math.round((b - a) / 1440);
const lastDayOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * Starts of occurrences on local days in [fromDay, toDay), for a routine whose
 * first occurrence is `first`. Same local clock time each day (DST-safe).
 */
export function occurrences(
  first: EpochMin,
  rule: RepeatRule,
  fromDay: EpochMin,
  toDay: EpochMin,
  timeZone: string,
): EpochMin[] {
  const p0 = localParts(first, timeZone);
  const d0 = startOfLocalDay(first, timeZone);
  const w0 = startOfLocalWeek(first, timeZone);
  const out: EpochMin[] = [];
  const at = (lp: LocalParts) => zonedEpoch(lp.year, lp.month, lp.day, p0.hour, p0.minute, timeZone);
  for (let d = Math.max(startOfLocalDay(fromDay, timeZone), d0); d < toDay; d = addLocalDays(d, 1, timeZone)) {
    const lp = localParts(d, timeZone);
    let hit = false;
    if (rule.unit === "day") hit = daysBetween(d0, d) % rule.every === 0;
    else if (rule.unit === "week") {
      const weeks = Math.round(daysBetween(w0, startOfLocalWeek(d, timeZone)) / 7);
      hit = weeks % rule.every === 0 && (rule.weekdays ?? [p0.weekday]).includes(lp.weekday);
    } else {
      const months = (lp.year - p0.year) * 12 + (lp.month - p0.month);
      const day = Math.min(p0.day, lastDayOfMonth(lp.year, lp.month));
      hit = months % rule.every === 0 && lp.day === day;
    }
    if (hit) out.push(at(lp));
  }
  return out;
}

/** "YYYY-MM-DD" of the local day containing t. */
export function localDate(t: EpochMin, timeZone: string): string {
  const p = localParts(t, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** A routine: has a valid rule and a fixed first start. */
export const isRoutine = (t: Pick<Task, "repeat" | "pinnedStart">): boolean =>
  !!t.repeat && t.pinnedStart != null && parseRepeat(t.repeat) != null;
