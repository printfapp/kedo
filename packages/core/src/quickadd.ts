// Quick-add text syntax.
//
//   Mop floor 20m @me #chores >1.1 ^1 !sat 9:30
//
// Symbols are language-neutral; whatever isn't a token is the task name, in
// any language. Keywords `after <wbs>`, `under <wbs>`, `at <time>` are English
// aliases, recognised only when followed by something that fits.
import { parseDuration } from "./duration";
import { formatRepeat, parseRepeat } from "./repeat";
import { localParts, parseClock, zonedEpoch } from "./time";
import type { DepType, EpochMin } from "./types";

export type DaySpec =
  | { kind: "weekday"; weekday: number } // 0 = Sunday
  | { kind: "relative"; days: number } // 0 today, 1 tomorrow…
  | { kind: "date"; year: number | null; month: number; day: number };

export interface AtSpec {
  day: DaySpec | null;
  /** Minutes after local midnight. */
  time: number | null;
  endTime: number | null;
}

export interface QuickDep {
  ref: string;
  type: DepType;
  lagMin: number;
}

export type TokenKind = "name" | "duration" | "assignee" | "tag" | "dep" | "parent" | "at" | "repeat" | "error";

export interface QuickToken {
  kind: TokenKind;
  text: string;
  /** Character offsets in the input, for highlighting. */
  from: number;
  to: number;
  message?: string;
}

export interface QuickDraft {
  name: string;
  durationMin: number | null;
  /** The first @person (the lead); see `assignees` for all of them. */
  assignee: string | null;
  /** Every @person, in order (`@me @alex`): they do it together. */
  assignees: string[];
  tags: string[];
  deps: QuickDep[];
  parent: string | null;
  at: AtSpec | null;
  /** `!later`: no start yet — the task waits in the Inbox (manual, unpinned). */
  later: boolean;
  /** `!anytime`: never planned; logged when it happens. */
  anytime: boolean;
  /** `!maybe`: optional — may or may not happen. */
  optional: boolean;
  /** `~daily`, `~5d`, `~mon,wed`, `~每天`: canonical repeat rule (core/repeat). */
  repeat: string | null;
  tokens: QuickToken[];
}

// ---------- tokenizer ----------

interface RawToken {
  text: string; // without quotes
  raw: string;
  quoted: boolean; // whole token was "…" → literal name text
  prefix: string; // @ # > ^ ! ~ when the value was quoted, e.g. @"Alex Wang"; >ss: for >ss:"Cook rice"
  from: number;
  to: number;
}

const OPEN_QUOTES = new Set(['"', "“", "「"]);
const CLOSE_FOR: Record<string, string> = { '"': '"', "“": "”", "「": "」" };
const PREFIXES = new Set(["@", "#", ">", "^", "!", "~"]);
const isSpace = (c: string) => /\s/u.test(c);

function tokenize(input: string): RawToken[] {
  const out: RawToken[] = [];
  let i = 0;
  while (i < input.length) {
    const c = input[i] as string;
    if (isSpace(c)) {
      i++;
      continue;
    }
    const from = i;
    let prefix = "";
    let q = c;
    const typed = c === ">" ? /^(fs|ss|ff|sf):/i.exec(input.slice(i + 1, i + 4)) : null;
    if (PREFIXES.has(c) && OPEN_QUOTES.has(input[i + 1] ?? "")) {
      prefix = c;
      q = input[i + 1] as string;
      i++;
    } else if (typed && OPEN_QUOTES.has(input[i + 4] ?? "")) {
      // >ss:"Cook rice": a typed link to a task whose name has spaces
      prefix = `>${typed[1]}:`;
      q = input[i + 4] as string;
      i += 4;
    }
    if (OPEN_QUOTES.has(q)) {
      const close = input.indexOf(CLOSE_FOR[q] as string, i + 1);
      const end = close === -1 ? input.length : close;
      const text = input.slice(i + 1, end);
      i = close === -1 ? input.length : close + 1;
      out.push({ text, raw: input.slice(from, i), quoted: !prefix, prefix, from, to: i });
      continue;
    }
    while (i < input.length && !isSpace(input[i] as string)) i++;
    const raw = input.slice(from, i);
    out.push({ text: raw, raw, quoted: false, prefix: "", from, to: i });
  }
  return out;
}

// ---------- token parsers ----------

const CJK_UNITS: [RegExp, string][] = [
  [/天/g, "d"],
  [/小时|小時|钟头/g, "h"],
  [/分钟|分鐘|分/g, "m"],
];

/** A duration with an explicit unit ("20m", "1h30", "1小时30分钟"). Bare numbers don't count here. */
export function parseDurationToken(text: string): number | null {
  let s = text.trim();
  for (const [re, unit] of CJK_UNITS) s = s.replace(re, unit);
  if (!/^\d+(?:\.\d+)?[dhm]/i.test(s)) return null;
  return parseDuration(s);
}

const WEEKDAY_WORDS: Record<string, number> = {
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
};
const CN_WEEKDAY: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const RELATIVE: Record<string, number> = { today: 0, tod: 0, tomorrow: 1, tmr: 1, 今天: 0, 明天: 1, 后天: 2, 後天: 2 };

export function parseDay(text: string): DaySpec | null {
  const s = text.trim().toLowerCase();
  if (s in WEEKDAY_WORDS) return { kind: "weekday", weekday: WEEKDAY_WORDS[s] as number };
  if (s in RELATIVE) return { kind: "relative", days: RELATIVE[s] as number };
  const cn = /^(?:周|週|星期|礼拜)([日天一二三四五六])$/.exec(s);
  if (cn) return { kind: "weekday", weekday: CN_WEEKDAY[cn[1] as string] as number };
  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (full) return { kind: "date", year: Number(full[1]), month: Number(full[2]), day: Number(full[3]) };
  const md = /^(\d{1,2})-(\d{1,2})$/.exec(s);
  if (md) return { kind: "date", year: null, month: Number(md[1]), day: Number(md[2]) };
  return null;
}

/** "14:00" or "14:00-15:30" */
function parseTimeOrRange(text: string): { time: number; endTime: number | null } | null {
  const [a, b, ...rest] = text.split(/[-–~～]/);
  if (rest.length || a === undefined) return null;
  const time = parseClock(a);
  if (time == null) return null;
  if (b === undefined) return { time, endTime: null };
  const endTime = parseClock(b);
  return endTime == null ? null : { time, endTime };
}

const DEP_RE = /^(?:(fs|ss|ff|sf):)?(.+?)(?:([+-])(.+))?$/i;

function parseDep(body: string): QuickDep | null {
  const m = DEP_RE.exec(body);
  if (!m?.[2]) return null;
  let lagMin = 0;
  if (m[3]) {
    const lag = parseDurationToken(m[4] ?? "");
    if (lag == null) return null;
    lagMin = m[3] === "-" ? -lag : lag;
  }
  return { ref: m[2], type: ((m[1] ?? "FS").toUpperCase() as DepType) || "FS", lagMin };
}

const WBS_RE = /^\d+(?:\.\d+)*$/;

// ---------- parser ----------

export function parseQuickAdd(input: string): QuickDraft {
  const raw = tokenize(input);
  const draft: QuickDraft = {
    name: "",
    durationMin: null,
    assignee: null,
    assignees: [],
    tags: [],
    deps: [],
    parent: null,
    at: null,
    later: false,
    anytime: false,
    optional: false,
    repeat: null,
    tokens: [],
  };
  const nameParts: string[] = [];
  const tok = (kind: TokenKind, first: RawToken, last: RawToken = first, message?: string) =>
    draft.tokens.push({ kind, text: input.slice(first.from, last.to), from: first.from, to: last.to, message });
  const name = (t: RawToken) => {
    nameParts.push(t.text);
    tok("name", t);
  };

  for (let i = 0; i < raw.length; i++) {
    const t = raw[i] as RawToken;
    const next = raw[i + 1];
    if (t.quoted) {
      name(t);
      continue;
    }
    const sym = t.prefix ? (t.prefix[0] as string) : t.text[0] || "";
    const body = t.prefix ? t.text : t.text.slice(1);
    const lower = t.text.toLowerCase();

    if (sym === "@" && body) {
      if (!draft.assignees.some((a) => a.toLowerCase() === body.toLowerCase())) draft.assignees.push(body);
      draft.assignee = draft.assignees[0] ?? null;
      tok("assignee", t);
    } else if (sym === "#" && body) {
      if (!draft.tags.includes(body)) draft.tags.push(body);
      tok("tag", t);
    } else if (sym === "^" && body) {
      draft.parent = body;
      tok("parent", t);
    } else if (sym === ">" && body) {
      const dep = t.prefix
        ? { ref: body, type: (t.prefix.length > 1 ? t.prefix.slice(1, 3).toUpperCase() : "FS") as DepType, lagMin: 0 }
        : parseDep(body);
      if (dep) {
        draft.deps.push(dep);
        tok("dep", t);
      } else tok("error", t, t, `Can't read dependency “${t.raw}”. Use >1.1, >ss:1.1 or >1.1+10m.`);
    } else if (sym === "!" && body.toLowerCase() === "later") {
      draft.later = true;
      draft.anytime = false;
      draft.at = null;
      tok("at", t);
    } else if (sym === "!" && (body.toLowerCase() === "maybe" || body === "也许")) {
      draft.optional = true;
      tok("at", t);
    } else if (sym === "!" && body.toLowerCase() === "anytime") {
      draft.anytime = true;
      draft.later = false;
      draft.at = null;
      tok("at", t);
    } else if (sym === "~" && body) {
      const rule = parseRepeat(body);
      if (rule) {
        draft.repeat = formatRepeat(rule);
        tok("repeat", t);
      } else
        tok("error", t, t, `Can't read repeat “${t.raw}”. Use ~daily, ~weekdays, ~weekly, ~monthly, ~5d or ~mon,wed.`);
    } else if (sym === "!" && body) {
      const used = readAt(body, next);
      if (used) {
        draft.at = used.at;
        if (used.consumedNext && next) {
          tok("at", t, next);
          i++;
        } else tok("at", t);
      } else tok("error", t, t, `Can't read time “${t.raw}”. Use !9:30, !sat 14:00 or !14:00-15:00.`);
    } else if ((lower === "after" || lower === "under") && next && !next.quoted && WBS_RE.test(next.text)) {
      if (lower === "after") draft.deps.push({ ref: next.text, type: "FS", lagMin: 0 });
      else draft.parent = next.text;
      tok(lower === "after" ? "dep" : "parent", t, next);
      i++;
    } else if (lower === "at" && next && !next.quoted && (parseTimeOrRange(next.text) || parseDay(next.text))) {
      const used = readAt(next.text, raw[i + 2]) as { at: AtSpec; consumedNext: boolean };
      const last = used.consumedNext ? (raw[i + 2] as RawToken) : next;
      draft.at = used.at;
      tok("at", t, last);
      i += used.consumedNext ? 2 : 1;
    } else if (draft.durationMin == null && parseDurationToken(t.text) != null) {
      draft.durationMin = parseDurationToken(t.text);
      tok("duration", t);
    } else {
      name(t);
    }
  }
  draft.name = nameParts.join(" ").trim();
  return draft;
}

function readAt(body: string, next: RawToken | undefined): { at: AtSpec; consumedNext: boolean } | null {
  const tr = parseTimeOrRange(body);
  if (tr) return { at: { day: null, ...tr }, consumedNext: false };
  const day = parseDay(body);
  if (!day) return null;
  const ntr = next && !next.quoted ? parseTimeOrRange(next.text) : null;
  if (ntr) return { at: { day, ...ntr }, consumedNext: true };
  return { at: { day, time: null, endTime: null }, consumedNext: false };
}

// ---------- resolving & formatting ----------

/**
 * Turns an AtSpec into a start instant (and a duration for ranges), relative to `now` in `timeZone`.
 * Weekdays mean the next such day, today included; a date without a year means this year.
 */
export function resolveAt(
  at: AtSpec,
  now: EpochMin,
  timeZone: string,
): { start: EpochMin; durationMin: number | null } {
  const today = localParts(now, timeZone);
  let { year, month, day } = today;
  if (at.day?.kind === "relative" || at.day?.kind === "weekday") {
    const add = at.day.kind === "relative" ? at.day.days : (at.day.weekday - today.weekday + 7) % 7;
    const d = new Date(Date.UTC(year, month - 1, day + add));
    year = d.getUTCFullYear();
    month = d.getUTCMonth() + 1;
    day = d.getUTCDate();
  } else if (at.day?.kind === "date") {
    year = at.day.year ?? year;
    month = at.day.month;
    day = at.day.day;
  }
  const time = at.time ?? 0;
  const start = zonedEpoch(year, month, day, Math.floor(time / 60), time % 60, timeZone);
  let durationMin: number | null = null;
  if (at.time != null && at.endTime != null) {
    durationMin = at.endTime - at.time;
    if (durationMin <= 0) durationMin += 1440; // 23:00-01:00 crosses midnight
  }
  return { start, durationMin };
}

/** Compact, re-parseable duration: 20 → "20m", 90 → "1h30", 120 → "2h", 2880 → "2d". */
export function durationToken(min: number): string {
  if (min > 0 && min % 1440 === 0) return `${min / 1440}d`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h${m}`;
}

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (min: number) => `${Math.floor(min / 60)}:${pad(min % 60)}`;
const WEEKDAY_SHORT = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function atText(at: AtSpec): string {
  const parts: string[] = [];
  if (at.day?.kind === "weekday") parts.push(WEEKDAY_SHORT[at.day.weekday] as string);
  else if (at.day?.kind === "relative") parts.push(["today", "tomorrow"][at.day.days] ?? "today");
  else if (at.day?.kind === "date")
    parts.push(`${at.day.year != null ? `${at.day.year}-` : ""}${pad(at.day.month)}-${pad(at.day.day)}`);
  if (at.time != null) parts.push(at.endTime != null ? `${clock(at.time)}-${clock(at.endTime)}` : clock(at.time));
  return `!${parts.join(" ")}`;
}

const needsQuote = (word: string) =>
  /^[@#>^!"“「]/.test(word) ||
  parseDurationToken(word) != null ||
  ["after", "under", "at"].includes(word.toLowerCase());
const symValue = (sym: string, v: string) => (/\s/u.test(v) ? `${sym}"${v}"` : `${sym}${v}`);

/** The text form of a draft — the form's live "As text" line. parseQuickAdd(formatQuickAdd(d)) ≈ d. */
export function formatQuickAdd(d: Omit<QuickDraft, "tokens" | "assignees"> & { assignees?: string[] }): string {
  const out: string[] = [];
  const words = d.name.split(/\s+/u).filter(Boolean);
  out.push(words.some(needsQuote) ? `"${d.name}"` : d.name);
  if (d.durationMin != null) out.push(durationToken(d.durationMin));
  for (const a of d.assignees?.length ? d.assignees : d.assignee ? [d.assignee] : []) out.push(symValue("@", a));
  for (const tag of d.tags) out.push(symValue("#", tag));
  for (const dep of d.deps) {
    const type = dep.type === "FS" ? "" : `${dep.type.toLowerCase()}:`;
    const lag = dep.lagMin === 0 ? "" : `${dep.lagMin > 0 ? "+" : "-"}${durationToken(Math.abs(dep.lagMin))}`;
    out.push(/\s/u.test(dep.ref) ? `>${type}"${dep.ref}"` : `>${type}${dep.ref}${lag}`);
  }
  if (d.parent) out.push(symValue("^", d.parent));
  if (d.later) out.push("!later");
  else if (d.anytime) out.push("!anytime");
  else if (d.at) out.push(atText(d.at));
  if (d.optional) out.push("!maybe");
  if (d.repeat) out.push(symValue("~", d.repeat.replace(/^every (\d+\w)$/, "$1")));
  return out.filter(Boolean).join(" ");
}
