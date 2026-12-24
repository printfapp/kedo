// A tracker's page: today's count and amount, the time
// since the last one, a day × hour grid and per-day bars for the last two
// weeks, and the entries (click to change; CSV). Also where a tracker is
// changed or deleted, and where a new one is made (trackerId "new").
import {
  addLocalDays,
  type Entry,
  formatAmounts,
  localParts,
  startOfLocalDay,
  sumEntries,
  type Tracker,
} from "@kedo/core";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Toast } from "@/components/ui/toast";
import { entrySummary, useEntryActions, useTrackerEntries, useTrackers } from "@/lib/entries";
import { fmtClock, fmtDate, fmtDayShort, fmtDur } from "@/lib/format";
import { usePeople } from "@/lib/kedo";
import { useNow } from "@/lib/now";
import { saveText } from "@/lib/save";
import { useUi } from "@/lib/store";
import { TrackerForm } from "./TrackerForm";

const DAYS = 14;
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function TrackerPage({ trackerId }: { trackerId: string }) {
  const { data: trackers, isLoading } = useTrackers();
  const navigate = useNavigate();
  if (trackerId === "new")
    return (
      <Page>
        <h1 className="m-0 text-lg font-semibold">New tracker</h1>
        <TrackerForm
          onSaved={(t) => void navigate({ to: "/trackers/$trackerId", params: { trackerId: t.id } })}
          onCancel={() => void navigate({ to: "/trackers" })}
        />
      </Page>
    );
  if (isLoading)
    return (
      <Page>
        <div className="text-muted">Loading…</div>
      </Page>
    );
  const t = trackers?.find((x) => x.id === trackerId);
  if (!t)
    return (
      <Page>
        <div className="text-muted">This tracker isn't there any more.</div>
      </Page>
    );
  return <TrackerView key={t.id} tracker={t} />;
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-6">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {/* Every tracker's page (and a new one) leads back to the list. */}
        <Link
          to="/trackers"
          aria-label="Back to Trackers"
          className="-mb-2 flex items-center gap-0.5 self-start text-sm text-muted hover:text-ink"
        >
          <ChevronLeft size={16} aria-hidden /> Trackers
        </Link>
        {children}
      </div>
      <Toast />
    </div>
  );
}

function TrackerView({ tracker: t }: { tracker: Tracker }) {
  const now = useNow();
  const today = startOfLocalDay(now, TZ);
  const from = addLocalDays(today, -(DAYS - 1), TZ);
  const to = addLocalDays(today, 1, TZ);
  const all = useTrackerEntries(from, to).data;
  const entries = useMemo(() => (all ?? []).filter((e) => e.trackerId === t.id), [all, t.id]);
  const me = usePeople().data?.find((p) => p.isSelf)?.id ?? null;
  const { trackNow } = useEntryActions();
  const [editing, setEditing] = useState(false);

  const days = Array.from({ length: DAYS }, (_, i) => addLocalDays(from, i, TZ));
  const ofDay = (d: number) => entries.filter((e) => e.at >= d && e.at < addLocalDays(d, 1, TZ));
  const todays = sumEntries(ofDay(today), now);
  const last = entries.filter((e) => e.at <= now).at(-1);
  const perDay = days.map((d) => sumEntries(ofDay(d), now));
  const unit = t.unit;
  const barOf = (s: (typeof perDay)[number]) => (unit ? (s.amounts[unit] ?? 0) : s.count);
  const max = Math.max(1, ...perDay.map(barOf));
  // Day × hour: how many started in each hour.
  const grid = days.map((d) => {
    const row = Array.from({ length: 24 }, () => 0);
    for (const e of ofDay(d)) row[localParts(e.at, TZ).hour] = (row[localParts(e.at, TZ).hour] ?? 0) + 1;
    return row;
  });
  const gridMax = Math.max(1, ...grid.flat());

  const csv = () => {
    const keys = t.fields.map((f) => f.key);
    const q = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const lines = [
      ["start", "end", ...t.fields.map((f) => f.label), ...(unit ? [`amount (${unit})`] : []), "note"],
      ...entries.map((e) => [
        new Date(e.at * 60000).toISOString(),
        e.end == null ? "" : new Date(e.end * 60000).toISOString(),
        ...keys.map((k) => String(e.values[k] ?? "")),
        ...(unit ? [e.amount == null ? "" : String(e.amount)] : []),
        e.note,
      ]),
    ];
    // A BOM so Excel reads UTF-8.
    void saveText(`${t.name}.csv`, `﻿${lines.map((l) => l.map(q).join(",")).join("\r\n")}\r\n`, "text/csv");
  };

  return (
    <Page>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="m-0 text-lg font-semibold">
          <span aria-hidden>{t.icon}</span> {t.name}
        </h1>
        <div className="flex-1" />
        <Button variant="primary" onClick={() => void trackNow(t, me)}>
          Log now
        </Button>
        <Button onClick={() => useUi.getState().set({ entryEdit: { trackerId: t.id } })}>Log with details…</Button>
        {!editing && (
          <Button variant="ghost" onClick={() => setEditing(true)}>
            Edit tracker
          </Button>
        )}
      </div>
      {editing && <TrackerForm tracker={t} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />}

      <div className="grid grid-cols-3 gap-3">
        <Stat label="Today" value={String(todays.count)} />
        <Stat
          label={unit ? `Today (${unit})` : "Today's time"}
          value={unit ? formatAmounts({ [unit]: todays.amounts[unit] ?? 0 }) : fmtDur(todays.minutes)}
        />
        <Stat
          label="Since the last one"
          value={last ? fmtDur(now - (last.end ?? last.at)) : "—"}
          sub={last ? `${fmtDate(last.at, TZ)} ${fmtClock(last.at, TZ)}` : undefined}
        />
      </div>

      <section aria-label="Per day" className="rounded-xl border border-line bg-panel p-3">
        <div className="mb-2 text-[11px] font-semibold tracking-wide text-muted uppercase">
          Per day ({unit ? unit : "count"}), last {DAYS} days
        </div>
        <div className="flex h-28 items-end gap-1">
          {perDay.map((s, i) => (
            <div
              key={days[i]}
              className="flex flex-1 flex-col items-center gap-1"
              title={`${fmtDate(days[i] ?? 0, TZ)}: ${s.count}${unit ? ` · ${formatAmounts(s.amounts)}` : ""}`}
            >
              <span className="text-[10px] text-muted tabular-nums">{barOf(s) || ""}</span>
              <div className="w-full rounded-t bg-accent/70" style={{ height: `${(barOf(s) / max) * 80}px` }} />
              <span className="text-[10px] text-muted">{fmtDayShort(days[i] ?? 0, TZ)}</span>
            </div>
          ))}
        </div>
      </section>

      <section aria-label="By hour" className="overflow-x-auto rounded-xl border border-line bg-panel p-3">
        <div className="mb-2 text-[11px] font-semibold tracking-wide text-muted uppercase">By hour</div>
        <table className="border-separate border-spacing-0.5 text-[10px] text-muted">
          <thead>
            <tr>
              <th />
              {Array.from({ length: 24 }, (_, h) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: hours
                <th key={h} className="w-5 font-normal">
                  {h % 3 === 0 ? h : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, i) => (
              <tr key={days[i]}>
                <th className="pr-1 text-right font-normal">{fmtDayShort(days[i] ?? 0, TZ)}</th>
                {row.map((n, h) => (
                  <td
                    // biome-ignore lint/suspicious/noArrayIndexKey: hours
                    key={h}
                    title={n ? `${n} at ${h}:00` : undefined}
                    className="h-4 w-5 rounded-sm"
                    style={{
                      background: n
                        ? `color-mix(in srgb, var(--color-accent) ${Math.round(20 + 80 * (n / gridMax))}%, transparent)`
                        : "var(--color-line-soft)",
                    }}
                  />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section aria-label="Entries" className="rounded-xl border border-line bg-panel p-3">
        <div className="mb-2 flex items-center">
          <div className="text-[11px] font-semibold tracking-wide text-muted uppercase">Entries, last {DAYS} days</div>
          <div className="flex-1" />
          <Button variant="ghost" size="sm" onClick={csv} disabled={!entries.length}>
            Export CSV
          </Button>
        </div>
        {entries.length === 0 ? (
          <div className="py-4 text-center text-muted">Nothing logged yet.</div>
        ) : (
          <ul className="flex flex-col">
            {[...entries].reverse().map((e: Entry) => (
              <li key={e.id}>
                <button
                  type="button"
                  onClick={() => useUi.getState().set({ entryEdit: { id: e.id } })}
                  className="flex w-full gap-3 rounded px-2 py-1 text-left hover:bg-ground"
                >
                  <span className="w-28 shrink-0 text-muted tabular-nums">
                    {fmtDayShort(e.at, TZ)} {fmtClock(e.at, TZ)}
                    {e.end != null ? `–${fmtClock(e.end, TZ)}` : ""}
                  </span>
                  <span>{entrySummary(t, e) || "—"}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Page>
  );
}

function Stat(p: { label: string; value: string; sub?: string }) {
  return (
    <section aria-label={p.label} className="rounded-lg border border-line bg-panel px-3 py-2">
      <div className="text-xs text-muted">{p.label}</div>
      <div className="text-lg font-semibold tabular-nums">{p.value}</div>
      {p.sub && <div className="text-[11px] text-muted">{p.sub}</div>}
    </section>
  );
}
