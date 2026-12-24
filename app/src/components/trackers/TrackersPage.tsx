// All trackers: one
// sidebar entry leads here, however many trackers there are. The pinned ones
// (top bar) with today's count and the last 7 days; the rest as tiles. Click
// to log; the pin puts one in the top bar (up to 6); the name opens its page.
// Below, the ready-made sets the workspace hasn't got (all of them while it
// has no trackers: lib/trackerSets.ts).
import { addLocalDays, type Entry, formatAmounts, startOfLocalDay, sumEntries, type Tracker } from "@kedo/core";
import { Link } from "@tanstack/react-router";
import { Pin, PinOff, Plus } from "lucide-react";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Toast } from "@/components/ui/toast";
import { useTrackers } from "@/lib/entries";
import { fmtDur } from "@/lib/format";
import { usePeople } from "@/lib/kedo";
import { useNow } from "@/lib/now";
import { HERE, MAX_PINNED, pinnedOf, togglePin, useQuickTrack } from "@/lib/quickTrack";
import { toast, useUi } from "@/lib/store";
import { useTrackerSets } from "@/lib/trackerSets";
import { cn } from "@/lib/utils";
import { useRecentEntries } from "./QuickTrack";

export function TrackersPage() {
  const trackers = useTrackers().data ?? [];
  const pinnedIds = useUi((u) => u.pinnedTrackers);
  const pinned = pinnedOf(trackers, pinnedIds);
  const entries = useRecentEntries();
  const me = usePeople().data?.find((p) => p.isSelf)?.id ?? null;
  const [q, setQ] = useState("");
  const match = (t: Tracker) => t.name.toLowerCase().includes(q.trim().toLowerCase());
  const others = trackers.filter((t) => !pinned.includes(t) && match(t));
  const sets = useTrackerSets();
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-6">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
        <div className="flex items-center gap-3">
          <h1 className="m-0 flex-1 text-lg font-semibold">Trackers</h1>
          <Input
            aria-label="Find a tracker"
            placeholder="Find a tracker"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="w-56"
          />
          <Link
            to="/trackers/$trackerId"
            params={{ trackerId: "new" }}
            className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 font-medium text-white hover:bg-accent-strong"
          >
            <Plus size={14} aria-hidden /> New tracker
          </Link>
        </div>
        {sets.none && <ReadySets sets={sets} first />}
        {!sets.none && (
          <>
            <section aria-label="Pinned" className="flex flex-col gap-2">
              <div className="text-[11px] font-semibold tracking-wide text-muted uppercase">
                Pinned to the top bar · {pinned.length} of {MAX_PINNED}
              </div>
              {pinned.length === 0 && <div className="text-muted">Pin a tracker below to log it from the top bar.</div>}
              <div className="grid grid-cols-3 gap-3">
                {pinned.filter(match).map((t) => (
                  <Card key={t.id} t={t} entries={entries} me={me} pinned trackers={trackers} />
                ))}
              </div>
            </section>
            <section aria-label="All trackers" className="flex flex-col gap-2">
              <div className="text-[11px] font-semibold tracking-wide text-muted uppercase">
                {pinned.length ? "Others" : "All trackers"} · click to log now
              </div>
              {others.length === 0 && <div className="text-muted">{q ? "None matches." : "No others."}</div>}
              <div className="grid grid-cols-6 gap-2">
                {others.map((t) => (
                  <Card key={t.id} t={t} entries={entries} me={me} trackers={trackers} />
                ))}
              </div>
            </section>
            {!q && sets.offered.length > 0 && <ReadySets sets={sets} />}
          </>
        )}
      </div>
      <Toast />
    </div>
  );
}

function Card(p: { t: Tracker; entries: readonly Entry[]; me: string | null; pinned?: boolean; trackers: Tracker[] }) {
  const { t } = p;
  const now = useNow();
  const { tap } = useQuickTrack(p.me);
  const running = useUi((u) => u.timers[t.id]);
  const mine = p.entries.filter((e) => e.trackerId === t.id && e.at <= now);
  const last = mine.at(-1);
  const today = startOfLocalDay(now, HERE);
  const todays = mine.filter((e) => e.at >= today);
  const sum = sumEntries(todays, now).amounts;
  const days = Array.from({ length: 7 }, (_, i) => {
    const from = addLocalDays(today, i - 6, HERE);
    const to = addLocalDays(from, 1, HERE);
    return mine.filter((e) => e.at >= from && e.at < to).length;
  });
  const top = Math.max(1, ...days);
  const pin = () => {
    if (!togglePin(p.trackers, t.id)) toast(`The top bar holds ${MAX_PINNED}: unpin one first.`);
  };
  return (
    <section
      aria-label={t.name}
      className={cn(
        "group/card relative flex flex-col gap-1 rounded-lg border border-line bg-panel p-2.5",
        running != null && "border-accent bg-accent-soft",
      )}
    >
      <button
        type="button"
        onClick={() => tap(t)}
        title={t.kind === "span" ? (running != null ? "Stop the timer" : "Start a timer") : "Log one now"}
        className="flex flex-col items-start gap-0.5 text-left"
      >
        <span className={cn("font-medium", p.pinned && "text-[14px]")}>
          <span aria-hidden>{t.icon}</span> {t.name}
        </span>
        <span className="text-[11px] text-muted">
          {running != null
            ? `running ${fmtDur(now - running)}`
            : last
              ? `${fmtDur(now - (last.end ?? last.at))} ago`
              : "nothing yet"}
        </span>
      </button>
      {p.pinned && (
        <>
          <div className="text-[12px]">
            Today: <span className="font-semibold tabular-nums">{todays.length}</span>
            {Object.keys(sum).length > 0 && <span className="text-muted"> · {formatAmounts(sum)}</span>}
          </div>
          <div className="flex h-8 items-end gap-1" title="The last 7 days">
            {days.map((n, i) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: one bar per day, in order
                key={i}
                className={cn("flex-1 rounded-sm", i === 6 ? "bg-accent" : "bg-accent/30")}
                style={{ height: `${Math.max(6, (n / top) * 100)}%` }}
              />
            ))}
          </div>
        </>
      )}
      <div className="absolute top-1.5 right-1.5 flex gap-0.5 opacity-0 group-hover/card:opacity-100 focus-within:opacity-100">
        <button
          type="button"
          aria-label={p.pinned ? `Unpin ${t.name}` : `Pin ${t.name}`}
          title={p.pinned ? "Take it off the top bar" : "Put it in the top bar"}
          onClick={pin}
          className="rounded p-0.5 text-muted hover:bg-chip hover:text-ink"
        >
          {p.pinned ? <PinOff size={13} aria-hidden /> : <Pin size={13} aria-hidden />}
        </button>
        <Link
          to="/trackers/$trackerId"
          params={{ trackerId: t.id }}
          aria-label={`Open ${t.name}`}
          title="Its page: entries, charts, settings"
          className="rounded px-1 text-[11px] text-muted hover:bg-chip hover:text-ink"
        >
          Open
        </Link>
      </div>
    </section>
  );
}

/** The ready-made sets not added yet; while there are no trackers, the way to start. */
function ReadySets({ sets, first }: { sets: ReturnType<typeof useTrackerSets>; first?: boolean }) {
  return (
    <section aria-label="Ready-made trackers" className="flex flex-col gap-2">
      <div className="text-[11px] font-semibold tracking-wide text-muted uppercase">Ready-made trackers</div>
      {first && (
        <div className="text-muted">
          No trackers yet. Add a ready-made set to start (you can change or delete any of them later), or make your own
          with New tracker.
        </div>
      )}
      <div className="grid grid-cols-3 gap-3">
        {sets.offered.map(({ set, adds }) => (
          <div key={set.id} className="flex flex-col gap-2 rounded-lg border border-line bg-panel p-3">
            <div className="font-semibold">{set.name}</div>
            <div className="flex-1 text-[13px] text-muted">{adds}</div>
            <button
              type="button"
              aria-label={`Add ${set.name}`}
              disabled={sets.busy != null}
              onClick={() => void sets.add(set.id)}
              className="h-8 self-start rounded-md bg-accent px-3 font-medium text-white hover:bg-accent-strong disabled:opacity-60"
            >
              {sets.busy === set.id ? "Adding…" : "Add"}
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
