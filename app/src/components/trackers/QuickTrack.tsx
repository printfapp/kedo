// Quick track: the pinned
// trackers in the top bar, the Track box (L), and the bar of running timers.
import type { Tracker } from "@kedo/core";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, Plus, Timer } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTrackerEntries, useTrackers } from "@/lib/entries";
import { fmtClock, fmtDur } from "@/lib/format";
import { useNow } from "@/lib/now";
import { byRecent, describeLine, HERE, lineAction, parseLine, pinnedOf, useQuickTrack } from "@/lib/quickTrack";
import { useUi } from "@/lib/store";
import { cn } from "@/lib/utils";

const DAY = 1440;

/** The last two weeks of tracker entries (for "ago" and recent-first). */
export function useRecentEntries() {
  const now = useNow();
  const from = Math.floor(now / DAY) * DAY - 14 * DAY;
  return useTrackerEntries(from, from + 16 * DAY).data ?? [];
}

export const openTrackBox = (text = "") => useUi.getState().set({ trackBox: text });

/** Top bar: the pinned trackers (one tap logs; a span starts / stops its timer; ▾ the Track box). */
export function PinnedTrackers({ me }: { me: string | null }) {
  const trackers = useTrackers().data ?? [];
  const pinned = pinnedOf(
    trackers,
    useUi((u) => u.pinnedTrackers),
  );
  const timers = useUi((u) => u.timers);
  const entries = useRecentEntries();
  const now = useNow();
  const { tap } = useQuickTrack(me);
  return (
    <fieldset aria-label="Pinned trackers" className="flex min-w-0 items-center gap-1">
      <legend className="sr-only">Pinned trackers</legend>
      {/* In a narrow window the pins that don't fit wrap onto a second line, which is
          hidden: they go whole, instead of running into the buttons beside them. */}
      <div className="flex h-7 min-w-0 flex-wrap items-center justify-end gap-x-1 overflow-hidden">
        {/* Zero wide, so the first line can be empty: even one pin that doesn't fit goes. */}
        <span aria-hidden className="h-7 w-0" />
        {pinned.map((t) => {
          const last = entries.filter((e) => e.trackerId === t.id && e.at <= now).at(-1);
          const running = timers[t.id];
          const ago =
            running != null ? fmtDur(now - running) : last ? `${fmtDur(now - (last.end ?? last.at))} ago` : "";
          return (
            <span
              key={t.id}
              className={cn(
                "my-px flex items-center rounded-md ring-1 ring-line ring-inset",
                running != null && "bg-accent-soft ring-accent",
              )}
            >
              <button
                type="button"
                title={
                  t.kind === "span"
                    ? running != null
                      ? `Stop ${t.name}`
                      : `Start ${t.name} now`
                    : `Log ${t.name} now (the same as last time)`
                }
                onClick={() => tap(t)}
                className="flex items-center gap-1 rounded-l-md px-2 py-0.5 hover:bg-chip"
              >
                <span aria-hidden>{t.icon}</span> {t.name}
                {ago && (
                  <span aria-hidden className="text-[11px] text-muted tabular-nums">
                    {ago}
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-label={`${t.name}: more`}
                title="Amount, time, details"
                onClick={() => openTrackBox(`${t.name.toLowerCase()} `)}
                className="rounded-r-md border-l border-line px-1 py-1 text-muted hover:bg-chip hover:text-ink"
              >
                <ChevronDown size={12} aria-hidden />
              </button>
            </span>
          );
        })}
      </div>
      <Button
        variant="outline"
        size="sm"
        className="shrink-0"
        title="Track something (L)"
        onClick={() => openTrackBox()}
      >
        <Plus size={13} aria-hidden /> Track
      </Button>
    </fieldset>
  );
}

/** Running timers, under the top bar: "😴 Sleep since 15:02 · 1h 12m · Stop · Discard". */
export function TimerBar({ me }: { me: string | null }) {
  const timers = useUi((u) => u.timers);
  const trackers = useTrackers().data ?? [];
  const now = useNow();
  const { stop } = useQuickTrack(me);
  const running = Object.entries(timers).flatMap(([id, at]) => {
    const t = trackers.find((x) => x.id === id);
    return t ? [{ t, at }] : [];
  });
  if (!running.length) return null;
  return (
    <section
      aria-label="Timers"
      className="flex flex-wrap gap-x-6 gap-y-1 border-b border-line bg-accent-soft px-4 py-1.5"
    >
      {running.map(({ t, at }) => (
        <div key={t.id} className="flex items-center gap-2">
          <Timer size={14} aria-hidden className="text-accent" />
          <span>
            <span aria-hidden>{t.icon}</span> <span className="font-medium">{t.name}</span> since {fmtClock(at, HERE)}
          </span>
          <span className="text-muted tabular-nums">{fmtDur(Math.max(0, now - at))}</span>
          <Button variant="primary" size="sm" onClick={() => void stop(t)}>
            Stop
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void stop(t, true)}>
            Discard
          </Button>
        </div>
      ))}
    </section>
  );
}

/** The Track box: pick a tile, or type a line ("feed 120 14:30") and Enter. L opens it. */
export function TrackBox({ me }: { me: string | null }) {
  const text = useUi((u) => u.trackBox);
  const ref = useRef<HTMLDialogElement>(null);
  const close = () => useUi.getState().set({ trackBox: null });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "l" && e.key !== "L") return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable], dialog[open]")) return;
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      openTrackBox();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const d = ref.current;
    if (text != null && d && !d.open) d.showModal();
    if (text == null && d?.open) d.close();
  }, [text]);

  return (
    <dialog
      ref={ref}
      aria-label="Track"
      onClose={close}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.target === e.currentTarget && close()}
      className="mx-auto mt-[12vh] w-[560px] max-w-[95vw] rounded-xl bg-panel p-0 text-[13px] text-ink shadow-[0_12px_40px_rgba(20,24,31,.18)] backdrop:bg-black/20"
    >
      {text != null && <TrackBoxBody start={text} me={me} close={close} />}
    </dialog>
  );
}

function TrackBoxBody({ start, me, close }: { start: string; me: string | null; close: () => void }) {
  const [text, setText] = useState(start);
  const trackers = useTrackers().data ?? [];
  const entries = useRecentEntries();
  const now = useNow();
  const timers = useUi((u) => u.timers);
  const navigate = useNavigate();
  const { tap, logLine } = useQuickTrack(me);
  const parsed = useMemo(() => parseLine(text, trackers, now, HERE), [text, trackers, now]);
  const line = parsed && !("error" in parsed) ? parsed : null;
  const error = parsed && "error" in parsed ? parsed.error : "";
  // Nothing by that name at all: offer to make it.
  const unknown =
    !!error && !trackers.some((t) => t.name.toLowerCase().startsWith(text.trim().split(/\s+/)[0]?.toLowerCase() ?? ""));
  const query = text.trim().toLowerCase();
  const tiles = useMemo(() => {
    const recent = byRecent(trackers, entries);
    if (!query) return recent.slice(0, 12);
    const first = query.split(/\s+/)[0] ?? "";
    return recent.filter((t) => t.name.toLowerCase().includes(first) || t.name.toLowerCase().startsWith(query));
  }, [trackers, entries, query]);

  const lastOf = (t: Tracker) => entries.filter((e) => e.trackerId === t.id && e.at <= now).at(-1);
  const details = () => {
    if (!line) return;
    close();
    useUi.getState().set({
      entryEdit: {
        trackerId: line.tracker.id,
        at: line.at ?? undefined,
        end: line.end ?? undefined,
        amount: line.amount,
        values: Object.keys(line.values).length ? line.values : undefined,
      },
    });
  };
  const newTracker = () => {
    close();
    useUi.getState().set({ newTrackerName: text.trim() });
    void navigate({ to: "/trackers/$trackerId", params: { trackerId: "new" } });
  };

  return (
    <form
      className="flex flex-col gap-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (line) {
          close();
          void logLine(line);
        } else if (unknown) newTracker();
      }}
    >
      <Input
        aria-label="What to track"
        autoFocus
        placeholder="Type to search or log: feed 120 14:30 · diaper wet · sleep"
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="h-10 text-[14px]"
      />
      {line ? (
        <div role="status" className="flex items-center gap-2 rounded-md bg-ground px-3 py-2">
          <span className="min-w-0 flex-1 truncate">{describeLine(line, HERE, timers[line.tracker.id] != null)}</span>
          <Button size="sm" variant="ghost" onClick={details}>
            Details…
          </Button>
          <Button size="sm" variant="primary" type="submit">
            {lineAction(line, timers[line.tracker.id] != null)} <kbd className="text-[10px] opacity-80">↵</kbd>
          </Button>
        </div>
      ) : unknown ? (
        <div role="status" className="flex items-center gap-2 rounded-md bg-ground px-3 py-2 text-muted">
          <span className="flex-1">No tracker called “{text.trim()}”.</span>
          <Button size="sm" variant="primary" type="submit">
            <Plus size={13} aria-hidden /> New tracker “{text.trim()}”
          </Button>
        </div>
      ) : (
        error && (
          <div role="status" className="rounded-md bg-ground px-3 py-2 text-muted">
            {error}
          </div>
        )
      )}
      {tiles.length > 0 && (
        <div>
          <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">
            {query ? "Trackers" : "Recent · click to log now"}
          </div>
          <div className="grid grid-cols-4 gap-2">
            {tiles.map((t) => {
              const last = lastOf(t);
              const running = timers[t.id] != null;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    close();
                    tap(t);
                  }}
                  className={cn(
                    "flex flex-col items-start gap-0.5 rounded-lg border border-line px-2.5 py-2 text-left hover:border-accent hover:bg-accent-soft",
                    running && "border-accent bg-accent-soft",
                  )}
                >
                  <span className="truncate font-medium">
                    <span aria-hidden>{t.icon}</span> {t.name}
                  </span>
                  <span aria-hidden className="text-[11px] text-muted">
                    {running
                      ? "running · click to stop"
                      : last
                        ? `${fmtDur(now - (last.end ?? last.at))} ago`
                        : t.kind === "span"
                          ? "starts a timer"
                          : "—"}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="flex items-center justify-between text-[11px] text-muted">
        <span>Enter logs the line · Esc closes</span>
        <button type="button" className="hover:text-ink" onClick={newTracker}>
          + New tracker
        </button>
      </div>
    </form>
  );
}
