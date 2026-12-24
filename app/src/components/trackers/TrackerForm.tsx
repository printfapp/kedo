// Make or change a tracker: name, icon, a moment / span / either,
// the unit of its amount, and its fields (a choice with options, a number, text).
import type { Tracker, TrackerField } from "@kedo/core";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { confirmBox } from "@/lib/ask";
import { kedo, qk } from "@/lib/kedo";
import { toast, useUi } from "@/lib/store";

interface Draft {
  /** The field's key when it exists already (entries keep their values under it). */
  key?: string;
  label: string;
  type: TrackerField["type"];
  options: string;
  unit: string;
}

const keyOf = (label: string, taken: Set<string>) => {
  const base =
    label
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "_")
      .replace(/^_|_$/g, "") || "field";
  let k = base;
  for (let i = 2; taken.has(k); i++) k = `${base}${i}`;
  taken.add(k);
  return k;
};

export function TrackerForm({
  tracker,
  onSaved,
  onCancel,
}: {
  tracker?: Tracker;
  onSaved: (t: Tracker) => void;
  /** Cancel (or Esc): nothing saved. */
  onCancel: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  // A new one named in the Track box starts with that name.
  const [name, setName] = useState(() => {
    if (tracker) return tracker.name;
    const n = useUi.getState().newTrackerName;
    useUi.getState().set({ newTrackerName: "" });
    return n;
  });
  const [icon, setIcon] = useState(tracker?.icon ?? "");
  const [kind, setKind] = useState<Tracker["kind"]>(tracker?.kind ?? "moment");
  const [unit, setUnit] = useState(tracker?.unit ?? "");
  const [fields, setFields] = useState<Draft[]>(
    (tracker?.fields ?? []).map((f) => ({
      key: f.key,
      label: f.label,
      type: f.type,
      options: (f.options ?? []).join(", "),
      unit: f.unit ?? "",
    })),
  );
  const set = (i: number, d: Partial<Draft>) => setFields(fields.map((f, j) => (j === i ? { ...f, ...d } : f)));

  const save = async () => {
    if (!name.trim()) return toast("Give the tracker a name.");
    // Fields that stay keep their keys, so entries keep their values.
    const kept = fields.filter((f) => f.label.trim());
    const taken = new Set(kept.flatMap((f) => (f.key ? [f.key] : [])));
    const out: TrackerField[] = kept.map((f) => {
      const key = f.key ?? keyOf(f.label, taken);
      const options = f.options
        .split(/[,，]/)
        .map((o) => o.trim())
        .filter(Boolean);
      return {
        key,
        label: f.label.trim(),
        type: f.type,
        ...(f.type === "choice" ? { options } : {}),
        ...(f.type === "number" && f.unit.trim() ? { unit: f.unit.trim() } : {}),
      };
    });
    const bad = out.find((f) => f.type === "choice" && !f.options?.length);
    if (bad) return toast(`${bad.label}: list its choices, separated by commas.`);
    const patch = { name: name.trim(), icon: icon.trim(), kind, unit: unit.trim(), fields: out };
    try {
      const t = tracker
        ? await kedo.updateTracker(tracker.id, patch)
        : await kedo.createTracker({ ...patch, sort: Date.now() / 1e9 });
      await qc.invalidateQueries({ queryKey: qk.trackers });
      onSaved(t);
    } catch (e) {
      toast(/unique|idx_trackers/i.test(String(e)) ? `There is a tracker called “${name.trim()}” already.` : String(e));
    }
  };

  const remove = async () => {
    if (!tracker) return;
    if (
      !(await confirmBox(`Delete the tracker “${tracker.name}”? Its entries stay, without a kind.`, {
        ok: "Delete",
        danger: true,
      }))
    )
      return;
    await kedo.deleteTracker(tracker.id);
    await qc.invalidateQueries({ queryKey: qk.trackers });
    // Back to the list (its page is gone).
    void navigate({ to: "/trackers" });
  };

  return (
    <form
      aria-label={tracker ? `Edit ${tracker.name}` : "New tracker"}
      className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <div className="flex gap-2">
        <Input
          aria-label="Icon"
          placeholder="🙂"
          value={icon}
          onChange={(e) => setIcon(e.target.value)}
          className="w-14"
        />
        <Input
          aria-label="Tracker name"
          placeholder="Name, e.g. Nap"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5">
          <span className="text-muted">Each one is</span>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as Tracker["kind"])}
            className="h-8 rounded-md border border-line bg-panel px-2"
          >
            <option value="moment">a moment</option>
            <option value="span">a span (start and end)</option>
            <option value="either">a moment or a span</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          <span className="text-muted">Unit</span>
          <input
            aria-label="Unit"
            placeholder="e.g. ml (empty: no amount)"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            className="h-8 w-48 rounded-md border border-line px-2"
          />
        </label>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Fields</legend>
        {fields.map((f, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows being edited have no ids
          <div key={i} className="flex flex-wrap items-center gap-2">
            <input
              aria-label={`Field ${i + 1} name`}
              placeholder="Field name"
              value={f.label}
              onChange={(e) => set(i, { label: e.target.value })}
              className="h-8 w-36 rounded-md border border-line px-2"
            />
            <select
              aria-label={`Field ${i + 1} type`}
              value={f.type}
              onChange={(e) => set(i, { type: e.target.value as Draft["type"] })}
              className="h-8 rounded-md border border-line bg-panel px-2"
            >
              <option value="choice">a choice</option>
              <option value="number">a number</option>
              <option value="text">text</option>
            </select>
            {f.type === "choice" && (
              <input
                aria-label={`Field ${i + 1} choices`}
                placeholder="Choices, separated by commas"
                value={f.options}
                onChange={(e) => set(i, { options: e.target.value })}
                className="h-8 min-w-48 flex-1 rounded-md border border-line px-2"
              />
            )}
            {f.type === "number" && (
              <input
                aria-label={`Field ${i + 1} unit`}
                placeholder="unit"
                value={f.unit}
                onChange={(e) => set(i, { unit: e.target.value })}
                className="h-8 w-20 rounded-md border border-line px-2"
              />
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`Remove field ${i + 1}`}
              onClick={() => setFields(fields.filter((_, j) => j !== i))}
            >
              ✕
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => setFields([...fields, { label: "", type: "choice", options: "", unit: "" }])}
        >
          + Add a field
        </Button>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" variant="primary">
          {tracker ? "Save" : "Make tracker"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <div className="flex-1" />
        {tracker && (
          <Button type="button" variant="ghost" className="text-now hover:text-now" onClick={() => void remove()}>
            Delete tracker
          </Button>
        )}
      </div>
    </form>
  );
}
