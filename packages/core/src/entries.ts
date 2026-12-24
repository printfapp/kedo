// Entries and trackers: sums for a task's actuals and for reports,
// checking an entry's fields against its tracker, and reading a "track" line
// ("poop soft", "feed bottle formula 120ml 14:20", "feed breast L 14:00-14:25").
import { addLocalDays } from "./calendar";
import { parseDuration } from "./duration";
import { parseQuickAdd, resolveAt } from "./quickadd";
import { parseLocal } from "./time";
import type { Entry, EpochMin, Tracker } from "./types";

/** Minutes of a span (a running one counts up to `now`); 0 for a moment. */
export function entryMinutes(e: Pick<Entry, "at" | "end">, now: EpochMin, running = false): number {
  if (e.end != null) return Math.max(0, e.end - e.at);
  return running ? Math.max(0, now - e.at) : 0;
}

export interface EntrySum {
  count: number;
  minutes: number;
  /** Amount per unit, e.g. { ml: 380 }. */
  amounts: Record<string, number>;
}

/** Count, time and amounts of some entries. */
export function sumEntries(entries: readonly Entry[], now: EpochMin): EntrySum {
  const s: EntrySum = { count: 0, minutes: 0, amounts: {} };
  for (const e of entries) {
    s.count++;
    s.minutes += entryMinutes(e, now, e.running);
    if (e.amount != null) s.amounts[e.unit] = (s.amounts[e.unit] ?? 0) + e.amount;
  }
  return s;
}

/**
 * When the next one is expected, from the gaps between the last ones: the
 * median of the gaps between starts in the last `days` days, ignoring gaps
 * longer than `maxGap` (a night); null with fewer than three entries or no
 * usable gap. Entries are the tracker's, in any order.
 */
export function expectedNext(
  entries: readonly Pick<Entry, "at">[],
  now: EpochMin,
  opts: { days?: number; maxGap?: number } = {},
): EpochMin | null {
  const days = opts.days ?? 3;
  const maxGap = opts.maxGap ?? 8 * 60;
  const starts = entries
    .map((e) => e.at)
    .filter((at) => at <= now && at > now - days * 1440)
    .sort((a, b) => a - b);
  if (starts.length < 3) return null;
  const gaps = starts
    .slice(1)
    .map((at, i) => at - (starts[i] as number))
    .filter((g) => g > 0 && g <= maxGap)
    .sort((a, b) => a - b);
  if (!gaps.length) return null;
  const mid = Math.floor(gaps.length / 2);
  const median =
    gaps.length % 2 ? (gaps[mid] as number) : Math.round(((gaps[mid - 1] as number) + (gaps[mid] as number)) / 2);
  return (starts.at(-1) as number) + median;
}

/** "180 ml", "180 ml · 2 g". */
export function formatAmounts(amounts: Record<string, number>): string {
  return Object.entries(amounts)
    .map(([u, n]) => `${Math.round(n * 100) / 100}${u ? ` ${u}` : ""}`)
    .join(" · ");
}

/** The problems with an entry's values for its tracker (empty: fine). */
export function checkEntry(t: Tracker, e: Pick<Entry, "end" | "values"> & { running?: boolean }): string[] {
  const out: string[] = [];
  if (t.kind === "moment" && (e.end != null || e.running)) out.push(`${t.name} is a moment, not a span.`);
  if (t.kind === "span" && e.end == null && !e.running) out.push(`${t.name} needs a start and an end.`);
  for (const [key, v] of Object.entries(e.values)) {
    const f = t.fields.find((x) => x.key === key);
    if (!f) out.push(`${t.name} has no field “${key}”.`);
    else if (f.type === "choice" && !f.options?.includes(String(v)))
      out.push(`${f.label}: one of ${f.options?.join(", ")}.`);
    else if (f.type === "number" && typeof v !== "number") out.push(`${f.label} is a number.`);
  }
  return out;
}

export interface TrackLine {
  tracker: Tracker;
  values: Record<string, string>;
  amount: number | null;
  /** The time words, for the caller to read in its time zone ("14:20", "yesterday 9:00-9:40"); "" for now. */
  when: string;
  /** A length ("25m"): a span of that long, ending at `when` or now. */
  lengthMin: number | null;
  note: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[()]/g, "").trim();

/**
 * Reads a track line. The first word names the tracker (or its start); then,
 * in any order: options of its choice fields (whole, or a word only one option
 * has: "formula", "L"), an amount in its unit ("120ml", "120 ml"), a time or a
 * range, a length; what's left is the note.
 */
export function parseTrack(line: string, trackers: readonly Tracker[]): TrackLine | { error: string } {
  const words = line.trim().split(/\s+/).filter(Boolean);
  const name = norm(words.shift() ?? "");
  if (!name) return { error: "Name a tracker." };
  const tracker =
    trackers.find((t) => norm(t.name) === name) ??
    (() => {
      const m = trackers.filter((t) => norm(t.name).startsWith(name));
      return m.length === 1 ? m[0] : undefined;
    })();
  if (!tracker) return { error: `No tracker “${name}”. Trackers: ${trackers.map((t) => t.name).join(", ")}.` };

  const values: Record<string, string> = {};
  let amount: number | null = null;
  const when: string[] = [];
  let lengthMin: number | null = null;
  const note: string[] = [];
  const unit = norm(tracker.unit);

  for (let i = 0; i < words.length; i++) {
    const w = words[i] as string;
    const lw = norm(w);
    // An amount: "120ml", "120 ml", or a bare "120" (the tracker has a unit).
    const am = /^(\d+(?:[.,]\d+)?)([a-zA-Z]*)$/.exec(w);
    if (unit && am && amount == null && (norm(am[2] ?? "") === unit || !am[2])) {
      amount = Number((am[1] as string).replace(",", "."));
      if (!am[2] && norm(words[i + 1] ?? "") === unit) i++;
      continue;
    }
    if (
      /^\d{1,2}[:：]\d{2}(-\d{1,2}[:：]\d{2})?$/.test(w) ||
      /^(today|yesterday|mon|tue|wed|thu|fri|sat|sun)$/i.test(w)
    ) {
      when.push(w);
      continue;
    }
    const len = parseDuration(w);
    if (len != null && /[a-z]$/i.test(w)) {
      lengthMin = len;
      continue;
    }
    // A choice option: the longest option matching these words, else a word only one option has.
    let matched = false;
    for (const f of tracker.fields) {
      if (f.type !== "choice" || values[f.key]) continue;
      const opts = (f.options ?? []).map((o) => ({ o, ws: norm(o).split(/\s+/) }));
      const whole = opts
        .filter(({ ws }) => ws.every((x, k) => norm(words[i + k] ?? "") === x))
        .sort((a, b) => b.ws.length - a.ws.length)[0];
      if (whole) {
        values[f.key] = whole.o;
        i += whole.ws.length - 1;
        matched = true;
        break;
      }
      const byWord = opts.filter(({ ws }) => ws.includes(lw));
      if (byWord.length === 1) {
        values[f.key] = (byWord[0] as { o: string }).o;
        matched = true;
        break;
      }
      if (byWord.length > 1) {
        // "bottle": which one? Take a later word that settles it ("bottle formula").
        const next = norm(words[i + 1] ?? "");
        const settled = byWord.filter(({ ws }) => ws.includes(next));
        if (settled.length === 1) {
          values[f.key] = (settled[0] as { o: string }).o;
          i++;
          matched = true;
          break;
        }
        return { error: `“${w}”: ${byWord.map((x) => x.o).join(" or ")}?` };
      }
    }
    if (!matched) note.push(w);
  }
  return { tracker, values, amount, when: when.join(" "), lengthMin, note: note.join(" ") };
}

/**
 * When a track line happened, in `tz`: now; a time ("14:20": the latest that
 * has passed — it happened, it isn't planned); a day and time; a range (a
 * span); a length ("25m": a span ending then, or now).
 */
export function trackTimes(
  r: Pick<TrackLine, "when" | "lengthMin">,
  now: EpochMin,
  tz: string,
): { at: EpochMin; end: EpochMin | null } | { error: string } {
  let at = now;
  let end: EpochMin | null = null;
  if (r.when) {
    const full = parseLocal(r.when, tz);
    if (full != null) at = full;
    else {
      const spec = parseQuickAdd(`x !${r.when.trim()}`).at;
      if (!spec) return { error: `Can't read time “${r.when}”. Use 9:30, sat 14:00 or 9:00-9:40.` };
      const w = resolveAt(spec, now, tz);
      at = w.start;
      if (w.durationMin != null) end = at + w.durationMin;
    }
    if (at > now && /^[\d:：\s-]+$/.test(r.when)) {
      // The same clock time a day earlier (addLocalDays gives a day's start).
      const back = addLocalDays(at, -1, tz) - addLocalDays(at, 0, tz);
      at += back;
      if (end != null) end += back;
    }
  }
  if (r.lengthMin != null) {
    if (r.when && end == null) end = at + r.lengthMin;
    else if (!r.when) {
      end = now;
      at = now - r.lengthMin;
    }
  }
  return { at, end };
}
