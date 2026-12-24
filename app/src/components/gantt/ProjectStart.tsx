// The project's start in the Gantt toolbar; opens the date-and-time picker. When the
// day changes it can move the fixed starts too, and what already happened.
import { dayDelta } from "@kedo/core";
import { useState } from "react";
import { WhenButton } from "@/components/ui/WhenPicker";
import { fmtDate, fmtDay, fmtWhen } from "@/lib/format";

export interface MoveOptions {
  fixed: boolean;
  history: boolean;
}

export function ProjectStart({
  value,
  tz,
  onChange,
}: {
  value: number;
  tz: string;
  /** The new start, the whole days it moved, and what to move with it. */
  onChange: (t: number, days: number, move: MoveOptions) => void;
}) {
  const [fixed, setFixed] = useState(true);
  const [history, setHistory] = useState(false);
  const days = (t: number | null) => (t == null ? 0 : dayDelta(value, t, tz));
  const by = (n: number) => `${n > 0 ? "+" : "−"}${Math.abs(n)} day${Math.abs(n) === 1 ? "" : "s"}`;
  return (
    <WhenButton
      value={value}
      tz={tz}
      title="Project starts"
      name="Project start"
      onSet={(t) => onChange(t, days(t), { fixed, history })}
      className="shrink-0 rounded px-1 text-muted hover:bg-ground hover:text-ink"
      ariaLabel={`Starts ${fmtDay(value, tz)} ${fmtWhen(value, tz, value)}`}
      buttonTitle="The project starts — click to change"
      extra={(picked) => {
        const n = days(picked);
        if (!n) return null;
        return (
          <fieldset className="flex flex-col gap-1 rounded-md bg-ground p-2 text-xs">
            <legend className="sr-only">Move with the start</legend>
            <label className="flex items-start gap-1.5">
              <input type="checkbox" checked={fixed} onChange={(e) => setFixed(e.target.checked)} />
              <span>
                Move fixed starts too ({by(n)}), keeping their times of day; routines start {by(n)} later or earlier.
              </span>
            </label>
            <label className="flex items-start gap-1.5">
              <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />
              <span>
                Also move what already happened ({by(n)}): done dates, routine days already used, logged time.
              </span>
            </label>
          </fieldset>
        );
      }}
    >
      {fmtDate(value, tz)} {fmtWhen(value, tz, value)}
    </WhenButton>
  );
}
