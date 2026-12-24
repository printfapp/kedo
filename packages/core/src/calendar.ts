// Calendar helpers: local day/week/month arithmetic in a time zone, and the
// side-by-side layout of overlapping events.

import { localParts, startOfLocalDay, zonedEpoch } from "./time";
import type { EpochMin } from "./types";

/** Start of the local day `n` days after the day containing `t` (DST-safe). */
export function addLocalDays(t: EpochMin, n: number, timeZone: string): EpochMin {
  const p = localParts(t, timeZone);
  return zonedEpoch(p.year, p.month, p.day + n, 0, 0, timeZone);
}

/** Start of the local week (Monday) containing `t`. */
export function startOfLocalWeek(t: EpochMin, timeZone: string): EpochMin {
  const wd = localParts(t, timeZone).weekday; // 0 = Sunday
  return addLocalDays(t, -((wd + 6) % 7), timeZone);
}

/** Start of the local month containing `t`, moved by `n` months. */
export function startOfLocalMonth(t: EpochMin, timeZone: string, n = 0): EpochMin {
  const p = localParts(t, timeZone);
  return zonedEpoch(p.year, p.month + n, 1, 0, 0, timeZone);
}

/** The local days [from, to) as day starts. */
export function localDays(from: EpochMin, to: EpochMin, timeZone: string): EpochMin[] {
  const out: EpochMin[] = [];
  for (let d = startOfLocalDay(from, timeZone); d < to; d = addLocalDays(d, 1, timeZone)) out.push(d);
  return out;
}

/** Six Monday-first weeks covering the month that contains `t`. */
export function monthGrid(t: EpochMin, timeZone: string): EpochMin[][] {
  let d = startOfLocalWeek(startOfLocalMonth(t, timeZone), timeZone);
  const weeks: EpochMin[][] = [];
  for (let w = 0; w < 6; w++) {
    const week: EpochMin[] = [];
    for (let i = 0; i < 7; i++) {
      week.push(d);
      d = addLocalDays(d, 1, timeZone);
    }
    weeks.push(week);
  }
  return weeks;
}

export interface Span {
  id: string;
  start: EpochMin;
  end: EpochMin;
}

/**
 * Lanes for overlapping events, like a calendar app: events that overlap form a
 * cluster; each gets the first free lane, and every event in a cluster shares
 * the cluster's lane count (so widths line up).
 */
export function layoutLanes(spans: readonly Span[], minLen = 15): Map<string, { lane: number; lanes: number }> {
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end || a.id.localeCompare(b.id));
  const out = new Map<string, { lane: number; lanes: number }>();
  let cluster: string[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = Number.NEGATIVE_INFINITY;
  const close = () => {
    for (const id of cluster) {
      const v = out.get(id);
      if (v) v.lanes = laneEnds.length;
    }
    cluster = [];
    laneEnds = [];
  };
  for (const s of sorted) {
    const end = Math.max(s.end, s.start + minLen); // short events still take room
    if (s.start >= clusterEnd) close();
    let lane = laneEnds.findIndex((e) => e <= s.start);
    if (lane < 0) {
      lane = laneEnds.length;
      laneEnds.push(end);
    } else laneEnds[lane] = end;
    out.set(s.id, { lane, lanes: 0 });
    cluster.push(s.id);
    clusterEnd = Math.max(clusterEnd, end);
  }
  close();
  return out;
}
