// Tracking: the form for a new or existing entry. Mounted once in
// the app's shell; useUi().entryEdit opens it from anywhere.
import { type Entry, localParts, type Tracker, zonedEpoch } from "@kedo/core";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useEntryActions, useTrackers } from "@/lib/entries";
import { fmtClock } from "@/lib/format";
import { qk } from "@/lib/kedo";
import { toast, useUi } from "@/lib/store";

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Edit an entry, or a new one for a tracker (useUi().entryEdit). */
export function EntryDialog({ me }: { me: string | null }) {
  const edit = useUi((u) => u.entryEdit);
  const trackers = useTrackers().data ?? [];
  const qc = useQueryClient();
  const tz = edit?.tz ?? HERE;
  const ref = useRef<HTMLDialogElement>(null);
  const close = () => useUi.getState().set({ entryEdit: null });
  useEffect(() => {
    const d = ref.current;
    if (edit && d && !d.open) d.showModal();
    if (!edit && d?.open) d.close();
  }, [edit]);
  // The entry, from whichever loaded range has it (Calendar, a tracker's page).
  const existing =
    edit && "id" in edit
      ? qc
          .getQueriesData<Entry[]>({ queryKey: qk.entries })
          .flatMap(([, list]) => list ?? [])
          .find((e) => e.id === edit.id)
      : undefined;
  const preset = edit && "trackerId" in edit ? edit : undefined;
  const tracker = trackers.find(
    (t) => t.id === (existing?.trackerId ?? (edit && "trackerId" in edit ? edit.trackerId : "")),
  );
  return (
    <dialog
      ref={ref}
      aria-label={tracker ? `${tracker.name} entry` : "Entry"}
      onClose={close}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.target === e.currentTarget && close()}
      className="m-auto w-[380px] max-w-[95vw] rounded-xl bg-panel p-0 text-[13px] text-ink shadow-[0_12px_40px_rgba(20,24,31,.18)] backdrop:bg-black/20"
    >
      {edit && tracker && (
        <EntryForm
          key={existing?.id ?? tracker.id}
          tracker={tracker}
          entry={existing}
          preset={preset}
          tz={tz}
          me={me}
          close={close}
        />
      )}
    </dialog>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
/** EpochMin ↔ the value of an <input type="datetime-local"> in `tz`. */
function toLocalInput(t: number, tz: string): string {
  const p = localParts(t, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}
function fromLocalInput(v: string, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  return zonedEpoch(y, mo, d, h, mi, tz);
}

function EntryForm(p: {
  tracker: Tracker;
  entry?: Entry;
  /** A new one's values to start with (the Track box's line). */
  preset?: { at?: number; end?: number; amount?: number | null; values?: Record<string, string> };
  tz: string;
  me: string | null;
  close: () => void;
}) {
  const { tracker: t, entry, tz } = p;
  const { create, update, remove } = useEntryActions();
  const remembered = useUi((u) => u.lastTrack[t.id]);
  const last =
    p.preset?.values || p.preset?.amount != null
      ? { values: p.preset.values ?? {}, amount: p.preset.amount ?? null }
      : remembered;
  const now = Math.floor(Date.now() / 60000);
  const [at, setAt] = useState(toLocalInput(entry?.at ?? p.preset?.at ?? now, tz));
  const [span, setSpan] = useState(t.kind === "span" || entry?.end != null || p.preset?.end != null);
  const [end, setEnd] = useState(toLocalInput(entry?.end ?? p.preset?.end ?? now, tz));
  const [values, setValues] = useState<Record<string, string>>(
    entry ? Object.fromEntries(Object.entries(entry.values).map(([k, v]) => [k, String(v)])) : (last?.values ?? {}),
  );
  const [amount, setAmount] = useState(String(entry?.amount ?? last?.amount ?? ""));
  const [note, setNote] = useState(entry?.note ?? "");
  const save = async () => {
    const a = fromLocalInput(at, tz);
    const e = span ? fromLocalInput(end, tz) : null;
    if (a == null || (span && (e == null || e <= a))) {
      toast("Check the times: the end comes after the start.");
      return;
    }
    const num = amount.trim() === "" ? null : Number(amount.replace(",", "."));
    if (num != null && !Number.isFinite(num)) {
      toast(`The amount is a number (${t.unit}).`);
      return;
    }
    const clean = Object.fromEntries(Object.entries(values).filter(([, v]) => v));
    const patch = { at: a, end: e, values: clean, amount: t.unit ? num : null, unit: t.unit, note: note.trim() };
    if (entry) await update(entry.id, patch);
    else await create({ ...patch, trackerId: t.id, personId: t.personId ?? p.me });
    useUi
      .getState()
      .set({ lastTrack: { ...useUi.getState().lastTrack, [t.id]: { values: clean, amount: patch.amount } } });
    p.close();
  };
  return (
    <form
      className="flex flex-col gap-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="text-[15px] font-semibold">
        <span aria-hidden>{t.icon}</span> {t.name}
        {entry && <span className="ml-2 font-normal text-muted">{fmtClock(entry.at, tz)}</span>}
      </div>
      <Field label={span ? "Start" : "Time"}>
        {(id) => <Input id={id} type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />}
      </Field>
      {t.kind === "either" && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={span} onChange={(e) => setSpan(e.target.checked)} /> It lasted a while
        </label>
      )}
      {span && (
        <Field label={"End"}>
          {(id) => <Input id={id} type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />}
        </Field>
      )}
      {t.fields.map((f) => (
        <Field key={f.key} label={f.label}>
          {(id) =>
            f.type === "choice" ? (
              <select
                id={id}
                value={values[f.key] ?? ""}
                onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                className="h-8 rounded-md border border-line bg-panel px-2"
              >
                <option value="">—</option>
                {f.options?.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            ) : (
              <Input
                id={id}
                value={values[f.key] ?? ""}
                onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
              />
            )
          }
        </Field>
      ))}
      {t.unit && (
        <Field label={`Amount (${t.unit})`}>
          {(id) => <Input id={id} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
      )}
      <Field label={"Note"}>{(id) => <Input id={id} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      <div className="flex gap-2">
        <Button type="submit" variant="primary">
          {entry ? "Save" : "Log it"}
        </Button>
        <Button type="button" variant="ghost" onClick={p.close}>
          Cancel
        </Button>
        <div className="flex-1" />
        {entry && (
          <Button
            type="button"
            variant="ghost"
            onClick={async () => {
              await remove(entry.id);
              p.close();
            }}
          >
            Delete
          </Button>
        )}
      </div>
    </form>
  );
}

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-muted">
        {label}
      </label>
      {children(id)}
    </div>
  );
}
