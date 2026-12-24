// Month view: six Monday-first weeks. Tasks are listed per day; dragging a task
// (or an Inbox task) onto another day keeps its clock time.
import { localParts, type Person } from "@kedo/core";
import { useState } from "react";
import { fmtClock } from "@/lib/format";
import { useUi } from "@/lib/store";
import { cn } from "@/lib/utils";
import { type CalTask, TASK_MIME } from "./TimeGrid";

const MAX = 4;
const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function MonthGrid(p: {
  weeks: number[][];
  month: number;
  items: CalTask[];
  people: Map<string, Person>;
  tz: string;
  now: number;
  /** Clock time (minutes after midnight) for Inbox tasks dropped on a day. */
  defaultClock: number;
  onMoveToDay: (id: string, dayStart: number, keepClock: boolean) => void;
  onOpenDay: (dayStart: number) => void;
}) {
  const selectedId = useUi((u) => u.selectedId);
  const [over, setOver] = useState<number | null>(null);
  const today = localParts(p.now, p.tz);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-panel">
      <div className="grid shrink-0 grid-cols-7 border-b border-line">
        {DOW.map((d) => (
          <div key={d} className="border-l border-line py-1.5 text-center text-xs font-semibold text-muted">
            {d}
          </div>
        ))}
      </div>
      <div data-testid="calendar-grid" className="grid min-h-0 flex-1 grid-rows-6">
        {p.weeks.map((week) => (
          <div key={week[0]} className="grid min-h-0 grid-cols-7 border-b border-line-soft">
            {week.map((day, i) => {
              const next = week[i + 1] ?? day + 1440;
              const lp = localParts(day, p.tz);
              const isToday = lp.year === today.year && lp.month === today.month && lp.day === today.day;
              const items = p.items
                .filter((it) => it.start < next && Math.max(it.end, it.start + 1) > day)
                .sort((a, b) => a.start - b.start);
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: drop target for mouse drags; the inspector sets dates by keyboard
                <div
                  key={day}
                  data-day={`${lp.year}-${String(lp.month).padStart(2, "0")}-${String(lp.day).padStart(2, "0")}`}
                  className={cn(
                    "flex min-h-0 flex-col gap-0.5 overflow-hidden border-l border-line-soft p-1",
                    lp.month !== p.month && "bg-ground/60 text-muted",
                    over === day && "bg-accent-soft",
                  )}
                  onDragOver={(e) => {
                    if (!e.dataTransfer.types.includes(TASK_MIME)) return;
                    e.preventDefault();
                    setOver(day);
                  }}
                  onDragLeave={() => setOver((o) => (o === day ? null : o))}
                  onDrop={(e) => {
                    const id = e.dataTransfer.getData(TASK_MIME);
                    setOver(null);
                    if (!id) return;
                    e.preventDefault();
                    p.onMoveToDay(id, day, e.dataTransfer.types.includes("application/x-kedo-keep-clock"));
                  }}
                >
                  <button
                    type="button"
                    onClick={() => p.onOpenDay(day)}
                    title="Open this day"
                    className={cn(
                      "self-start rounded px-1 text-xs font-semibold hover:bg-chip",
                      isToday && "bg-accent text-white hover:bg-accent",
                    )}
                  >
                    {lp.day}
                  </button>
                  {items.slice(0, MAX).map((it) => {
                    const color = it.task.assigneeId ? p.people.get(it.task.assigneeId)?.color : undefined;
                    return (
                      <button
                        key={it.task.id}
                        type="button"
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData(TASK_MIME, it.task.id);
                          e.dataTransfer.setData("application/x-kedo-keep-clock", "1");
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onClick={() => useUi.getState().select(it.task.id)}
                        onDoubleClick={() => useUi.getState().open(it.task.id)}
                        className={cn(
                          "flex min-w-0 items-center gap-1 rounded px-1 text-left text-xs hover:bg-chip",
                          selectedId === it.task.id && "bg-accent-soft",
                          it.task.doneAt != null && "text-muted line-through",
                        )}
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-[2px]"
                          style={{ background: color ?? "var(--color-faint)" }}
                        />
                        <span className="text-muted tabular-nums">{fmtClock(it.start, p.tz)}</span>
                        <span className="truncate">{it.task.name}</span>
                      </button>
                    );
                  })}
                  {items.length > MAX && (
                    <button
                      type="button"
                      onClick={() => p.onOpenDay(day)}
                      className="self-start px-1 text-xs text-muted hover:text-ink"
                    >
                      +{items.length - MAX} more
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
