// Entries and trackers in the app: the user's trackers, entries in a
// range, and one-tap tracking with Undo.
import type { EntryPatch } from "@kedo/client";
import { type Entry, formatAmounts, type Tracker } from "@kedo/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { kedo, qk } from "./kedo";
import { toast, useUi } from "./store";

export function useTrackers() {
  return useQuery({ queryKey: qk.trackers, queryFn: () => kedo.listTrackers(), staleTime: 60_000 });
}

/** Tracker entries (not time logs) overlapping [from, to). */
export function useTrackerEntries(from: number, to: number) {
  return useQuery({
    queryKey: [...qk.entries, from, to],
    queryFn: async () => (await kedo.listEntries({ from, to })).filter((e) => e.trackerId),
  });
}

/** Every entry overlapping [from, to): tracker entries and amounts recorded on tasks (Reports). */
export function useEntriesIn(from: number, to: number) {
  return useQuery({ queryKey: [...qk.entries, from, to, "all"], queryFn: () => kedo.listEntries({ from, to }) });
}

export function useEntryActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: qk.entries });
  /**
   * Shows a change in every loaded range right away (then reloads): a reload
   * alone can lose to a load of the same range that was already on its way.
   */
  const put = (id: string, e: Entry | null) => {
    for (const q of qc.getQueryCache().findAll({ queryKey: qk.entries })) {
      const [, from, to] = q.queryKey as [string, number, number];
      qc.setQueryData<Entry[]>(q.queryKey, (list) => {
        const rest = (list ?? []).filter((x) => x.id !== id);
        if (!e || e.at >= to || (e.end ?? e.at + 1) <= from) return rest;
        return [...rest, e].sort((a, b) => a.at - b.at);
      });
    }
  };
  const create = async (input: EntryPatch & { at: number }) => {
    const e = await kedo.createEntry(input);
    put(e.id, e);
    void refresh();
    return e;
  };
  const update = async (id: string, patch: EntryPatch) => {
    const e = await kedo.updateEntry(id, patch);
    put(id, e);
    void refresh();
  };
  const remove = async (id: string) => {
    await kedo.deleteEntry(id);
    put(id, null);
    void refresh();
  };
  /** One tap: log it now with the values used last time; Undo on the message. */
  const trackNow = async (t: Tracker, personId: string | null) => {
    const last = useUi.getState().lastTrack[t.id];
    const now = Math.floor(Date.now() / 60000);
    try {
      const e = await create({
        trackerId: t.id,
        personId: t.personId ?? personId,
        at: now,
        values: last?.values ?? {},
        amount: t.unit ? (last?.amount ?? null) : null,
        unit: t.unit,
      });
      toast(`${t.icon} ${t.name} logged${entrySummary(t, e) ? `: ${entrySummary(t, e)}` : ""}`, {
        label: "Undo",
        run: () => void remove(e.id),
      });
    } catch (err) {
      toast(`Couldn't log ${t.name}: ${String(err)}`);
    }
  };
  return { create, update, remove, trackNow };
}

/** "soft · yellow", "bottle (formula) · 120 ml". */
export function entrySummary(t: Tracker | undefined, e: Entry): string {
  const parts = (t?.fields ?? []).flatMap((f) => (e.values[f.key] != null ? [String(e.values[f.key])] : []));
  if (e.amount != null) parts.push(formatAmounts({ [e.unit]: e.amount }));
  if (e.note) parts.push(e.note);
  return parts.join(" · ");
}
