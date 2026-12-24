// Quick track:
// the trackers pinned to the top bar, timers for span trackers, and the Track
// box's typed line ("feed 120 14:30", "diaper wet", "sleep").
import { checkEntry, type Entry, parseTrack, type Tracker, trackTimes } from "@kedo/core";
import { useEntryActions } from "./entries";
import { fmtClock } from "./format";
import { toast, useUi } from "./store";

export const MAX_PINNED = 6;

/** This computer's time zone (trackers aren't in a project). */
export const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The pinned trackers, in order (none chosen yet: the first three). */
export function pinnedOf(trackers: readonly Tracker[], pinned: string[] | null): Tracker[] {
  if (!pinned) return trackers.slice(0, 3);
  return pinned.flatMap((id) => trackers.find((t) => t.id === id) ?? []);
}

/** Pin or unpin; false when it can't be pinned (already six). */
export function togglePin(trackers: readonly Tracker[], id: string): boolean {
  const now = pinnedOf(trackers, useUi.getState().pinnedTrackers).map((t) => t.id);
  if (now.includes(id)) {
    useUi.getState().set({ pinnedTrackers: now.filter((x) => x !== id) });
    return true;
  }
  if (now.length >= MAX_PINNED) return false;
  useUi.getState().set({ pinnedTrackers: [...now, id] });
  return true;
}

/** Most recently used first (then their own order). */
export function byRecent(trackers: readonly Tracker[], entries: readonly Entry[]): Tracker[] {
  const last = new Map<string, number>();
  for (const e of entries) if (e.trackerId) last.set(e.trackerId, Math.max(last.get(e.trackerId) ?? 0, e.at));
  return [...trackers].sort((a, b) => (last.get(b.id) ?? -1) - (last.get(a.id) ?? -1) || a.sort - b.sort);
}

/** What a typed line means (the same reading as `kedo track` and MCP's track). */
export interface Line {
  tracker: Tracker;
  /** null: now. */
  at: number | null;
  /** A range or a length was given: a span, logged as is. */
  end: number | null;
  amount: number | null;
  values: Record<string, string>;
  note: string;
}

/** null: nothing typed. */
export function parseLine(
  text: string,
  trackers: readonly Tracker[],
  now: number,
  tz: string,
): Line | { error: string } | null {
  if (!text.trim()) return null;
  const r = parseTrack(text, trackers);
  if ("error" in r) return r;
  const times = trackTimes(r, now, tz);
  if ("error" in times) return times;
  const end = times.end;
  const problems = end != null ? checkEntry(r.tracker, { end, values: {} }) : [];
  if (problems.length) return { error: problems.join(" ") };
  return {
    tracker: r.tracker,
    at: r.when || r.lengthMin != null ? times.at : null,
    end,
    amount: r.tracker.unit ? r.amount : null,
    values: r.values,
    note: r.note,
  };
}

/** "🍼 Feed · bottle (formula) · 120 ml · at 14:30" */
export function describeLine(l: Line, tz: string, running: boolean): string {
  const t = l.tracker;
  const parts = [`${t.icon} ${t.name}`];
  for (const f of t.fields) if (l.values[f.key] != null) parts.push(l.values[f.key] as string);
  if (l.amount != null) parts.push(`${l.amount} ${t.unit}`);
  if (l.note) parts.push(`“${l.note}”`);
  if (l.end != null && l.at != null) parts.push(`${fmtClock(l.at, tz)}–${fmtClock(l.end, tz)}`);
  else if (t.kind === "span")
    parts.push(l.at != null ? `timer from ${fmtClock(l.at, tz)}` : running ? "stop the timer" : "start a timer");
  else if (l.at != null) parts.push(`at ${fmtClock(l.at, tz)}`);
  return parts.join(" · ");
}

/** What Enter does with a line: "Log it", "Start", "Stop". */
export function lineAction(l: Line, running: boolean): string {
  if (l.tracker.kind !== "span" || l.end != null) return "Log it";
  return running && l.at == null ? "Stop" : "Start";
}

/**
 * Logging from the top bar, the Track box and the Trackers page: a span
 * tracker starts (or stops) its timer; anything else is logged now with the
 * values used last time, with Undo.
 */
export function useQuickTrack(me: string | null) {
  const { create, remove, trackNow } = useEntryActions();
  const now = () => Math.floor(Date.now() / 60000);

  const stop = async (t: Tracker, discard = false) => {
    const { timers, set } = useUi.getState();
    const at = timers[t.id];
    const rest = { ...timers };
    delete rest[t.id];
    set({ timers: rest });
    if (at == null || discard) return;
    const end = Math.max(now(), at + 1);
    try {
      const e = await create({ trackerId: t.id, personId: t.personId ?? me, at, end, values: {}, unit: t.unit });
      toast(`${t.icon} ${t.name} logged: ${fmtClock(at, HERE)}–${fmtClock(end, HERE)}`, {
        label: "Undo",
        run: () => void remove(e.id),
      });
    } catch (err) {
      toast(`Couldn't log ${t.name}: ${String(err)}`);
    }
  };

  const start = (t: Tracker, at = now()) => {
    const { timers, set } = useUi.getState();
    set({ timers: { ...timers, [t.id]: at } });
    toast(`${t.icon} ${t.name} started at ${fmtClock(at, HERE)}`);
  };

  /** One tap. */
  const tap = (t: Tracker) => {
    if (t.kind !== "span") return void trackNow(t, me);
    if (useUi.getState().timers[t.id] != null) return void stop(t);
    start(t);
  };

  /** A typed line. */
  const logLine = async (l: Line) => {
    const t = l.tracker;
    if (t.kind === "span" && l.end == null) {
      if (useUi.getState().timers[t.id] != null && l.at == null) return void stop(t);
      return start(t, l.at ?? now());
    }
    const values = Object.keys(l.values).length ? l.values : (useUi.getState().lastTrack[t.id]?.values ?? {});
    const amount = t.unit ? (l.amount ?? useUi.getState().lastTrack[t.id]?.amount ?? null) : null;
    try {
      const e = await create({
        trackerId: t.id,
        personId: t.personId ?? me,
        at: l.at ?? now(),
        end: l.end,
        values,
        amount,
        unit: t.unit,
        note: l.note,
      });
      useUi.getState().set({ lastTrack: { ...useUi.getState().lastTrack, [t.id]: { values, amount } } });
      toast(`${t.icon} ${t.name} logged${l.at != null ? ` at ${fmtClock(e.at, HERE)}` : ""}`, {
        label: "Undo",
        run: () => void remove(e.id),
      });
    } catch (err) {
      toast(`Couldn't log ${t.name}: ${String(err)}`);
    }
  };

  return { tap, start, stop, logLine };
}
