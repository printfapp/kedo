// Calendar › Day: what is running now (any project), or what is planned now.
import { assigneesOf, type Person } from "@kedo/core";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { amountSoFar, recordAmountOnDone } from "@/lib/amount";
import { fmtClock } from "@/lib/format";
import { kedo, useProjects } from "@/lib/kedo";
import { fmtElapsed, useSeconds } from "@/lib/now";
import { type LogMutations, projectKey, runningKey, type Scheduled, useRunning } from "@/lib/project";
import type { CalTask } from "./TimeGrid";

export function NowBanner(p: {
  s: Scheduled;
  items: CalTask[];
  me: Person | undefined;
  people: Map<string, Person>;
  now: number;
  logs: LogMutations;
  /** Stores a computed routine day (if needed) and gives its stored id. */
  ensure: (id: string) => Promise<string>;
}) {
  const { data: running = [] } = useRunning();
  const { data: projects = [] } = useProjects();
  const qc = useQueryClient();
  const sec = useSeconds(running.length > 0);
  const tz = p.s.data.project.timezone;
  const first = running.find((r) => r.log.personId === p.me?.id) ?? running[0];

  /** `added`: an amount just recorded on the timer's entry (its Stop asked), not in the data yet. */
  const markDone = async (taskId: string, projectId: string, added: number | null = null) => {
    const id = projectId === p.s.data.project.id ? await p.ensure(taskId) : taskId;
    const at = Math.floor(Date.now() / 60000);
    const t = p.s.byId.get(id) ?? p.s.byId.get(taskId);
    if (t && !(await recordAmountOnDone({ ...t, id }, at, amountSoFar(t, p.s.data.amounts) + (added ?? 0)))) return;
    await kedo.updateTask(id, { doneAt: at });
    await qc.invalidateQueries({ queryKey: projectKey(projectId) });
  };

  if (first) {
    const here = first.projectId === p.s.data.project.id;
    const planned = here ? p.s.result?.times.get(first.log.taskId) : undefined;
    const who = first.log.personId && first.log.personId !== p.me?.id ? p.people.get(first.log.personId)?.name : "";
    const other = here ? "" : projects.find((x) => x.id === first.projectId)?.name;
    return (
      <Banner label="Now">
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-base font-semibold">{first.taskName}</span>
          <span className="text-xs text-muted">
            {[
              planned ? `planned ${fmtClock(planned.start, tz)}–${fmtClock(planned.end, tz)}` : "",
              who ? `${who}'s timer` : "",
              other ? `in ${other}` : "",
              running.length > 1 ? `${running.length - 1} more running` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
        <span className="ml-auto font-mono text-2xl font-semibold tabular-nums" title="Elapsed">
          {fmtElapsed(sec - first.log.startedAt * 60)}
        </span>
        <Button variant="primary" onClick={() => p.logs.stop.mutate({ id: first.log.id })}>
          Stop timer
        </Button>
        <Button
          onClick={async () => {
            const added = await p.logs.stop.mutateAsync({ id: first.log.id });
            await markDone(first.log.taskId, first.projectId, added);
            await qc.invalidateQueries({ queryKey: runningKey });
          }}
        >
          Mark done
        </Button>
      </Banner>
    );
  }

  // Nothing running: my task planned now, else my next one today.
  const mine = p.items.filter(
    (it) => !!p.me && assigneesOf(it.task).includes(p.me.id) && it.task.doneAt == null && it.task.kind !== "milestone",
  );
  const current = mine.find((it) => it.start <= p.now && p.now < it.end);
  const next = mine.filter((it) => it.start > p.now).sort((a, b) => a.start - b.start)[0];
  const pick = current ?? next;
  if (!pick)
    return (
      <Banner label="Now">
        <span className="text-muted">Nothing planned for you right now.</span>
      </Banner>
    );
  return (
    <Banner label={current ? "Now" : "Next"}>
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-base font-semibold">{pick.task.name}</span>
        <span className="text-xs text-muted">
          planned {fmtClock(pick.start, tz)}–{fmtClock(pick.end, tz)}
        </span>
      </div>
      <Button
        variant="primary"
        className="ml-auto"
        onClick={async () => p.logs.start.mutate({ taskId: await p.ensure(pick.task.id), personId: p.me?.id ?? null })}
      >
        ▶ Start timer
      </Button>
      <Button onClick={() => void markDone(pick.task.id, p.s.data.project.id)}>Mark done</Button>
    </Banner>
  );
}

function Banner({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section
      aria-label="Now"
      className="mx-3 mt-3 flex shrink-0 items-center gap-3 rounded-xl border border-line bg-panel px-4 py-3 shadow-[0_1px_2px_rgba(0,0,0,.04)]"
    >
      <span className="rounded bg-now px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-white uppercase">
        {label}
      </span>
      {children}
    </section>
  );
}
