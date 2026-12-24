// The ready-made sets of trackers (Health, Habits, Baby; packages/client
// defaults.ts): a new workspace has no trackers, and where trackers are shown
// the sets it hasn't got yet are offered, each added with one tap (the
// Trackers page; another layout may use it too).
import { addTrackerSet, missingFrom, TRACKER_SETS, type TrackerSet } from "@kedo/client";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTrackers } from "./entries";
import { kedo, qk } from "./kedo";
import { toast } from "./store";

export interface OfferedSet {
  set: TrackerSet;
  /** What it would add: "💧 Water, 💊 Medicine, …". */
  adds: string;
}

/** The sets with a tracker the workspace doesn't have, and adding one. */
export function useTrackerSets() {
  const trackers = useTrackers().data;
  const qc = useQueryClient();
  const [busy, setBusy] = useState<TrackerSet["id"] | null>(null);
  const offered: OfferedSet[] = trackers
    ? TRACKER_SETS.flatMap((set) => {
        const missing = missingFrom(set, trackers);
        return missing.length ? [{ set, adds: missing.map((t) => `${t.icon} ${t.name}`).join(", ") }] : [];
      })
    : [];
  const add = async (id: TrackerSet["id"]) => {
    if (busy) return;
    setBusy(id);
    try {
      const made = await addTrackerSet(kedo, id);
      await qc.invalidateQueries({ queryKey: qk.trackers });
      if (made.length) toast(`Added ${made.map((t) => t.name).join(", ")}`);
    } catch (e) {
      toast(String(e));
    } finally {
      setBusy(null);
    }
  };
  return { loaded: !!trackers, none: !!trackers && !trackers.length, offered, add, busy };
}
