// Unscheduled tasks (manual, no start yet). Drag one onto the calendar to give
// it a start; type a line to add one.
import { isUnscheduled, type Person, parseQuickAdd, startOfLocalDay, type Tag } from "@kedo/core";
import { useState } from "react";
import { fmtClock, fmtDur } from "@/lib/format";
import { sortAtEnd } from "@/lib/ops";
import type { LogMutations, Scheduled, useTaskMutations } from "@/lib/project";
import { toast, useUi } from "@/lib/store";
import { cn } from "@/lib/utils";
import { TASK_MIME } from "./TimeGrid";

export function inboxTasks(s: Scheduled) {
  return s.ordered
    .filter((r) => !r.summary && isUnscheduled(r.task) && !r.task.anytime && r.task.doneAt == null)
    .map((r) => r.task);
}

/** Tasks logged when they happen (`at: anytime`), never planned. */
export function anytimeTasks(s: Scheduled) {
  return s.ordered.filter((r) => !r.summary && r.task.anytime).map((r) => r.task);
}

export function Inbox(p: {
  s: Scheduled;
  people: Map<string, Person>;
  tags: Map<string, Tag>;
  me: Person | undefined;
  m: ReturnType<typeof useTaskMutations>;
  logs: LogMutations;
  now: number;
}) {
  const selectedId = useUi((u) => u.selectedId);
  const [text, setText] = useState("");
  const list = inboxTasks(p.s);

  const add = async () => {
    const d = parseQuickAdd(text);
    if (!d.name) return;
    const named = d.assignees.map((a) => ({
      a,
      p: [...p.people.values()].find((x) => x.name.toLowerCase() === a.toLowerCase()),
    }));
    const missing = named.filter((x) => !x.p).map((x) => x.a);
    if (missing.length)
      toast(`No person “${missing.join("”, “")}” yet, so it's assigned to you. + Task can add people.`);
    const found = named.flatMap((x) => x.p?.id ?? []);
    const ids = found.length ? found : p.me ? [p.me.id] : [];
    const t = await p.m.create.mutateAsync({
      name: d.name,
      durationMin: d.durationMin ?? 30,
      assigneeIds: ids,
      mode: "manual",
      pinnedStart: null,
      anytime: d.anytime,
      optional: d.optional,
      parentId: null,
      sort: sortAtEnd(p.s.data.tasks, null),
    });
    useUi.getState().select(t.id);
    setText("");
  };

  return (
    <aside aria-label="Inbox" className="flex w-[220px] shrink-0 flex-col gap-2 border-r border-line bg-panel p-3">
      <div className="text-[11px] font-semibold tracking-wide text-muted uppercase">Inbox · unscheduled</div>
      <div className="text-xs text-muted">Drag onto the calendar to schedule. Dropping pins the start.</div>
      <input
        aria-label="Add to inbox"
        placeholder="+ Call plumber 15m · Poop 10m !anytime"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") void add();
          if (e.key === "Escape") setText("");
        }}
        className="h-8 rounded-md border border-field px-2 focus:border-accent focus:outline-none"
      />
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
        <Anytime s={p.s} people={p.people} me={p.me} logs={p.logs} now={p.now} />
        <div className="mt-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Waiting</div>
        {list.length === 0 && <div className="py-4 text-center text-xs text-muted">Nothing waiting.</div>}
        {list.map((t) => {
          const who = t.assigneeId ? p.people.get(t.assigneeId) : undefined;
          const tagText = t.tagIds
            .map((id) => p.tags.get(id)?.name)
            .filter(Boolean)
            .map((n) => `#${n}`)
            .join(" ");
          return (
            <button
              key={t.id}
              type="button"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(TASK_MIME, t.id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onClick={() => useUi.getState().select(t.id)}
              onDoubleClick={() => useUi.getState().open(t.id)}
              className={cn(
                "flex cursor-grab flex-col items-start gap-0.5 rounded-md border border-dashed bg-panel px-2 py-1.5 text-left active:cursor-grabbing",
                selectedId === t.id ? "border-accent bg-accent-soft" : "border-field hover:border-ink",
              )}
              style={{ borderLeft: `3px solid ${who?.color ?? "var(--color-faint)"}` }}
            >
              <span className="font-semibold">{t.name}</span>
              <span className="text-xs text-muted">
                {[fmtDur(t.durationMin), who?.name, tagText].filter(Boolean).join(" · ")}
              </span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}

/**
 * "Anytime" tasks: one click logs one occurrence ending now (its duration long),
 * ▶ starts a timer instead. They count as actual time only.
 */
function Anytime(p: {
  s: Scheduled;
  people: Map<string, Person>;
  me: Person | undefined;
  logs: LogMutations;
  now: number;
}) {
  const list = anytimeTasks(p.s);
  if (!list.length) return null;
  const tz = p.s.data.project.timezone;
  const today = startOfLocalDay(p.now, tz);
  return (
    <section aria-label="Anytime" className="flex flex-col gap-1">
      <div className="text-[11px] font-semibold tracking-wide text-muted uppercase">Anytime · log when it happens</div>
      {list.map((t) => {
        const who = (t.assigneeId ? p.people.get(t.assigneeId) : undefined) ?? p.me;
        const todays = p.s.data.logs.filter((l) => l.taskId === t.id && l.startedAt >= today);
        const last = todays.at(-1);
        const running = p.s.data.logs.some((l) => l.taskId === t.id && l.endedAt == null);
        return (
          <div
            key={t.id}
            data-anytime={t.name}
            className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1"
            style={{ borderLeft: `3px solid ${who?.color ?? "var(--color-faint)"}` }}
          >
            <button
              type="button"
              className="min-w-0 flex-1 text-left"
              onClick={() => useUi.getState().select(t.id)}
              onDoubleClick={() => useUi.getState().open(t.id)}
            >
              <div className="truncate font-semibold">{t.name}</div>
              <div className="text-[11px] text-muted">
                {todays.length
                  ? `×${todays.length} today · last ${fmtClock(last?.startedAt ?? 0, tz)}`
                  : "not today yet"}
              </div>
            </button>
            <button
              type="button"
              aria-label={`Log ${t.name}`}
              title={`It happened: log ${fmtDur(t.durationMin || 10)} ending now`}
              className="rounded border border-line px-1.5 text-xs font-semibold hover:border-ink"
              onClick={() => {
                const end = Math.floor(Date.now() / 60000);
                p.logs.add.mutate({
                  taskId: t.id,
                  personId: who?.id ?? null,
                  startedAt: end - (t.durationMin || 10),
                  endedAt: end,
                });
                toast(`Logged “${t.name}”.`);
              }}
            >
              + Log
            </button>
            <button
              type="button"
              aria-label={`Start timer for ${t.name}`}
              title="Start a timer"
              disabled={running}
              className="rounded border border-line px-1 text-xs hover:border-ink disabled:opacity-40"
              onClick={() => p.logs.start.mutate({ taskId: t.id, personId: who?.id ?? null })}
            >
              ▶
            </button>
          </div>
        );
      })}
    </section>
  );
}
