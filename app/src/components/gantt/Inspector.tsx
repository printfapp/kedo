import type { TaskPatch } from "@kedo/client";
import {
  assigneesOf,
  type ChecklistItem,
  type Dependency,
  type DepType,
  describeRepeat,
  formatAmounts,
  formatDuration,
  formatRepeat,
  isUnscheduled,
  localDate,
  localParts,
  type Person,
  parseDuration,
  parseQuickAdd,
  parseRepeat,
  resolveAt,
  sumEntries,
  type Tag,
  type Task,
  zonedEpoch,
} from "@kedo/core";
import { useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { WhenButton } from "@/components/ui/WhenPicker";
import { confirmBox, promptBox } from "@/lib/ask";
import { dayOf } from "@/lib/days";
import { useTrackers } from "@/lib/entries";
import { fmtDay, fmtWhen } from "@/lib/format";
import { kedo, qk } from "@/lib/kedo";
import { fmtElapsed, useNow, useSeconds } from "@/lib/now";
import { personColor } from "@/lib/ops";
import type { LogMutations, Scheduled, useTaskMutations } from "@/lib/project";
import { selection, toast, useUi } from "@/lib/store";
import { cn } from "@/lib/utils";
import { dailyIds } from "@/lib/view";

type Mut = ReturnType<typeof useTaskMutations>;

export interface InspectorProps {
  s: Scheduled;
  people: Person[];
  tags: Tag[];
  m: Mut;
  logs: LogMutations;
  onLink: (predId: string, succId: string) => void;
  onDelete: (id: string) => void;
  /** Edits a task; for a routine's day it asks This day / This and following / All days. */
  onUpdate: (id: string, patch: TaskPatch) => void;
  /** Stores a computed routine day (if needed) and gives its stored id. */
  ensure: (id: string) => Promise<string>;
}

const DEP_TYPES: DepType[] = ["FS", "SS", "FF", "SF"];

export function Inspector(props: InspectorProps) {
  // A string, so the selector's value is stable between renders.
  const picked = useUi((u) => selection(u).join(","));
  const ids = picked ? picked.split(",") : [];
  if (ids.length > 1) return <BulkEdit {...props} ids={ids} />;
  return <OneTask {...props} />;
}

/** Several rows picked (Ctrl/⌘- or Shift-click): change what they share, all at once. */
function BulkEdit({ s, people, tags, onUpdate, ids }: InspectorProps & { ids: string[] }) {
  const qc = useQueryClient();
  const list = ids.flatMap((id) => s.byId.get(id) ?? []);
  // Groups get their times from their subtasks, so duration, who and Happens skip them.
  const hasKids = new Set(s.data.tasks.flatMap((t) => (t.parentId ? [t.parentId] : [])));
  const leaves = list.filter((t) => !hasKids.has(t.id) || t.repeat);
  const each = (patch: TaskPatch, only = list) => {
    for (const t of only) onUpdate(t.id, patch);
  };
  const same = <T,>(f: (t: (typeof list)[number]) => T): T | undefined => {
    const v = list.map(f);
    return v.every((x) => x === v[0]) ? v[0] : undefined;
  };
  const who = same((t) => assigneesOf(t).join(","));
  const dur = same((t) => t.durationMin);
  const happens = same((t) => (t.skipped ? "skipped" : t.optional ? "maybe" : "sure"));
  const allDone = list.every((t) => t.doneAt != null);
  const usedTags = [...new Set(list.flatMap((t) => t.tagIds))];

  async function addTag(name: string) {
    const clean = name.trim().replace(/^#/, "");
    if (!clean) return;
    let tag = tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());
    if (!tag) {
      tag = await kedo.createTag(clean);
      await qc.invalidateQueries({ queryKey: qk.tags });
    }
    const id = tag.id;
    for (const t of list) if (!t.tagIds.includes(id)) onUpdate(t.id, { tagIds: [...t.tagIds, id] });
  }

  return (
    <Panel>
      <div className="text-[11px] font-semibold text-muted">{list.length} TASKS SELECTED</div>
      <div className="text-xs text-muted">
        Changes apply to all of them. Ctrl/⌘-click a row to add or remove it; a plain click selects one.
      </div>

      <Field label="Assignee">
        <select
          aria-label="Assignee for all"
          className="h-8 rounded-md border border-field bg-panel px-2"
          value={who === undefined || who.includes(",") ? "*" : who}
          onChange={(e) =>
            e.target.value !== "*" && each({ assigneeIds: e.target.value ? [e.target.value] : [] }, leaves)
          }
        >
          {(who === undefined || who.includes(",")) && <option value="*">{who ? "(several)" : "(mixed)"}</option>}
          <option value="">— nobody —</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Duration">
        <input
          key={String(dur)}
          aria-label="Duration for all"
          defaultValue={dur != null ? formatDuration(dur) : ""}
          placeholder="(mixed)"
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const v = e.currentTarget.value.trim();
            if (!v) return;
            const d = parseDuration(v);
            if (d == null || d < 0) return toast(`Can't read “${v}”. Try 20m, 1h30 or 2d.`);
            if (d !== dur)
              each(
                { durationMin: d },
                leaves.filter((t) => t.kind !== "milestone"),
              );
          }}
          className="h-8 rounded-md border border-field px-2 focus:border-accent focus:outline-none"
        />
      </Field>

      <Field label="Tags">
        <div className="flex flex-wrap items-center gap-1.5">
          {usedTags.map((tid) => (
            <span key={tid} className="flex items-center gap-1 rounded-full bg-chip px-2 py-0.5">
              #{tags.find((t) => t.id === tid)?.name ?? "?"}
              <span className="text-[10px] text-muted">{list.filter((t) => t.tagIds.includes(tid)).length}</span>
              <button
                type="button"
                aria-label="Remove tag from all"
                className="text-muted hover:text-ink"
                onClick={() => {
                  for (const t of list)
                    if (t.tagIds.includes(tid)) onUpdate(t.id, { tagIds: t.tagIds.filter((x) => x !== tid) });
                }}
              >
                ✕
              </button>
            </span>
          ))}
          <TagAdder tags={tags} onAdd={(n) => void addTag(n)} />
        </div>
      </Field>

      <Field label="Happens">
        <Segmented
          value={happens ?? ""}
          options={["sure", "maybe", "skipped"]}
          onChange={(v) => each({ optional: v !== "sure", skipped: v === "skipped" }, leaves)}
        />
      </Field>

      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          aria-label="Done (all)"
          checked={allDone}
          onChange={(e) =>
            e.target.checked
              ? each(
                  { doneAt: Math.floor(Date.now() / 60000) },
                  list.filter((t) => t.doneAt == null),
                )
              : each({ doneAt: null })
          }
        />
        Done
      </label>
    </Panel>
  );
}

function OneTask({ s, people, tags, m, logs, onLink, onDelete, onUpdate, ensure }: InspectorProps) {
  const id = useUi((u) => u.selectedId);
  const qc = useQueryClient();
  // A routine's day (computed or stored), or a task of the plan / a template.
  const found = dayOf(s, id);
  const task = found?.task ?? (id ? s.byId.get(id) : undefined);
  if (!task) {
    return (
      <Panel>
        <div className="text-muted">Select a task to see its details.</div>
      </Panel>
    );
  }
  const tz = s.data.project.timezone;
  const ref = s.projectStart;
  const dayTimes = found?.day.times.get(task.id);
  const tt = found
    ? dayTimes && {
        ...dayTimes,
        summary: found.day.tasks.some((t) => t.parentId === task.id),
        slack: 0,
        critical: false,
      }
    : s.result?.times.get(task.id);
  // A routine's own fields are the template for its days.
  const routine = !!task.repeat;
  // A routine and a routine's day have their own duration (the day's length);
  // other parents span their subtasks.
  const isDayRoot = !!found && found.day.root.id === task.id;
  const summary = !!tt?.summary && !routine && !isDayRoot;
  // A part of a routine (template), or any task of a routine's day.
  const inRoutine =
    !!found ||
    (() => {
      for (
        let t = task.parentId ? s.byId.get(task.parentId) : undefined;
        t;
        t = t.parentId ? s.byId.get(t.parentId) : undefined
      )
        if (t.repeat) return true;
      return false;
    })();
  // Start/end shown: a routine's own first occurrence, else the engine's.
  const shown = routine
    ? { start: task.pinnedStart, end: task.pinnedStart == null ? null : task.pinnedStart + task.durationMin }
    : { start: tt?.start ?? null, end: tt?.end ?? null };
  const update = (patch: TaskPatch) => onUpdate(task.id, patch);
  const label = (tid: string) => `${s.wbs.get(tid) ?? ""} ${s.byId.get(tid)?.name ?? "?"}`;
  const incoming = s.data.deps.filter((d) => d.succId === task.id);
  const daily = dailyIds(s.data.tasks);
  const outgoing = s.data.deps.filter((d) => d.predId === task.id);
  const violations = s.result?.violations.filter((v) => v.taskId === task.id) ?? [];
  const overlaps = s.result?.overlaps.filter((o) => o.a === task.id || o.b === task.id) ?? [];

  const driver = (() => {
    if (summary) return "Spans its subtasks.";
    if (routine) return "First occurrence; later ones keep this clock time.";
    if (task.anytime) return "Never planned: log it when it happens (Calendar › Anytime).";
    if (task.mode === "manual" && task.pinnedStart != null) return "Fixed start (manual).";
    if (isUnscheduled(task)) return "Not scheduled yet: it waits in the Inbox (shown here as if auto).";
    if (!tt) return "";
    for (const d of incoming) {
      const p = s.result?.times.get(d.predId);
      if (!p) continue;
      const dur = tt.end - tt.start;
      const at = { FS: p.end, SS: p.start, FF: p.end - dur, SF: p.start - dur }[d.type] + d.lagMin;
      if (at === tt.start) return `Start is driven by ${label(d.predId)} (${d.type}).`;
    }
    if (task.pinnedStart != null && task.pinnedStart === tt.start) return "Starts at its “not before” time.";
    if (tt.start === s.projectStart) return "Starts at the project start.";
    return "Start is driven by its parent.";
  })();

  const parseWhen = (v: string) => {
    const at = parseQuickAdd(`x !${v.trim()}`).at;
    return at ? resolveAt(at, tt?.start ?? ref, tz).start : null;
  };

  async function addPerson() {
    const name = await promptBox("New person's name", "", { ok: "Add" });
    if (!name) return;
    const p = await kedo.createPerson(name, personColor(people.length));
    await qc.invalidateQueries({ queryKey: qk.people });
    update({ assigneeIds: [...assigneesOf(task ?? {}), p.id] });
  }

  async function addTag(name: string) {
    const clean = name.trim().replace(/^#/, "");
    if (!clean) return;
    let tag = tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());
    if (!tag) {
      tag = await kedo.createTag(clean);
      await qc.invalidateQueries({ queryKey: qk.tags });
    }
    if (!task?.tagIds.includes(tag.id)) update({ tagIds: [...(task?.tagIds ?? []), tag.id] });
  }

  return (
    <Panel key={task.id}>
      <div className="flex items-center justify-between">
        <div className="text-[11px] font-semibold text-muted">
          {found
            ? `${found.day.routine.name.toUpperCase()} · ${fmtDay(found.day.times.get(found.day.root.id)?.start ?? 0, tz).toUpperCase()}${found.day.stored ? "" : " · NOT CHANGED YET"}`
            : routine
              ? `ROUTINE ${s.wbs.get(task.id) ?? ""}`
              : `TASK ${s.wbs.get(task.id) ?? ""}`}
        </div>
        <button
          type="button"
          aria-label="Close details"
          className="text-muted hover:text-ink"
          onClick={() => useUi.getState().set({ inspectorOpen: false })}
        >
          ✕
        </button>
      </div>

      <Field label="Name">
        <TextInput value={task.name} onCommit={(v) => v.trim() && update({ name: v.trim() })} big />
      </Field>

      {summary && task.pinnedStart != null && (
        // A start fixed while it was a task stays when it becomes a group: its subtasks
        // can't start earlier. Groups have no Scheduling control, so clear it here.
        <div className="flex items-center justify-between gap-2 rounded-md bg-chip px-2.5 py-2 text-xs">
          <span>
            Fixed start {fmtDay(task.pinnedStart, tz)} {fmtWhen(task.pinnedStart, tz, task.pinnedStart)}: its subtasks
            don't start earlier.
          </span>
          <Button size="sm" onClick={() => update({ mode: "auto", pinnedStart: null })}>
            Make auto
          </Button>
        </div>
      )}

      {!summary && !routine && (
        <div className="flex flex-wrap items-end gap-x-3 gap-y-1.5">
          <Field label="Scheduling">
            <Segmented
              value={task.anytime ? "anytime" : isUnscheduled(task) ? "later" : task.mode}
              options={["auto", "manual", "later", "anytime"]}
              onChange={(v) =>
                v === "manual"
                  ? update({ mode: "manual", pinnedStart: tt?.start ?? ref, anytime: false })
                  : v === "later"
                    ? update({ mode: "manual", pinnedStart: null, anytime: false })
                    : v === "anytime"
                      ? update({ mode: "manual", pinnedStart: null, anytime: true, repeat: null })
                      : update({ mode: "auto", pinnedStart: null, anytime: false })
              }
            />
          </Field>
          <label className="flex items-center gap-1.5 pb-1.5 text-muted">
            <input
              type="checkbox"
              checked={task.kind === "milestone"}
              onChange={(e) => update({ kind: e.target.checked ? "milestone" : "task" })}
            />
            Milestone
          </label>
        </div>
      )}

      {!summary && !routine && !task.anytime && (
        <Field label="Happens">
          <div className="flex flex-col gap-1">
            <Segmented
              value={task.skipped ? "skipped" : task.optional ? "maybe" : "sure"}
              options={["sure", "maybe", "skipped"]}
              onChange={(v) => update({ optional: v !== "sure", skipped: v === "skipped" })}
            />
            {task.optional && (
              <div className="text-xs text-muted">
                {task.skipped
                  ? "Won't happen: it takes no time, and tasks after it wait only for what it waited for. Its links stay."
                  : "Optional: the plan counts it until you choose Skipped."}
              </div>
            )}
          </div>
        </Field>
      )}

      <div className="grid grid-cols-3 gap-2">
        <Field label="Start">
          <WhenButton
            value={shown.start}
            tz={tz}
            title="Start"
            name="Start"
            disabled={summary}
            fallback={ref}
            parseText={parseWhen}
            note={task.mode === "manual" ? undefined : "Sets a fixed start (the task becomes manual)."}
            onSet={(t) => update({ mode: "manual", pinnedStart: t })}
            className={whenCls}
            buttonTitle="Click to pick a date and time"
          >
            {fmtWhen(shown.start, tz, ref) || "—"}
          </WhenButton>
        </Field>
        <Field label="Duration">
          <TextInput
            value={tt || routine ? formatDuration(summary && tt ? tt.end - tt.start : task.durationMin) : ""}
            disabled={summary || task.kind === "milestone"}
            onCommit={(v) => {
              const d = parseDuration(v);
              if (d != null && d >= 0) update({ durationMin: d });
              else toast(`Can't read “${v}”. Try 20m, 1h30 or 2d.`);
            }}
          />
        </Field>
        <Field label="End">
          <WhenButton
            value={shown.end}
            tz={tz}
            title="End"
            name="End"
            disabled={summary || task.kind === "milestone" || shown.start == null}
            parseText={parseWhen}
            note="Changes the duration; the start stays."
            onSet={(t) => {
              if (shown.start != null && t >= shown.start) update({ durationMin: t - shown.start });
              else toast("The end must be a time after the start.");
            }}
            className={whenCls}
            buttonTitle="Click to pick a date and time"
          >
            {fmtWhen(shown.end, tz, ref) || "—"}
          </WhenButton>
        </Field>
      </div>
      <div className="-mt-2 text-xs text-muted">
        {driver}
        {tt && !summary && !routine && tt.slack > 0 && ` Slack ${formatDuration(tt.slack)}.`}
        {tt?.critical && !routine && " On the critical path."}
      </div>

      {(routine || (task.mode === "manual" && task.pinnedStart != null && !inRoutine && !summary)) && (
        <RepeatField
          task={task}
          tz={tz}
          onChange={async (repeat) => {
            if (repeat !== null || !task.repeat) return update({ repeat, repeatUntil: null });
            // Never, on a routine: it ends after today; its past days stay.
            const today = localDate(Math.floor(Date.now() / 60000), tz);
            if (!(await confirmBox(`End “${task.name}” after today? Its past days stay.`, { ok: "End it" }))) return;
            update({ repeatUntil: today });
          }}
          onResume={() => update({ repeatUntil: null })}
        />
      )}

      {!summary && (
        <Field label="Assignee">
          {/* Several people do it together, each busy for all of it; the first is the lead. */}
          <div className="flex min-h-8 flex-wrap items-center gap-1">
            {assigneesOf(task).map((pid) => {
              const p = people.find((x) => x.id === pid);
              return (
                <span key={pid} className="flex items-center gap-1 rounded-full bg-chip px-2 py-0.5">
                  <span
                    className="h-2.5 w-2.5 rounded-[3px]"
                    style={{ background: p?.color ?? "var(--color-faint)" }}
                  />
                  {p?.name ?? "?"}
                  <button
                    type="button"
                    aria-label={`Remove ${p?.name ?? "person"}`}
                    className="text-muted hover:text-ink"
                    onClick={() => update({ assigneeIds: assigneesOf(task).filter((x) => x !== pid) })}
                  >
                    ✕
                  </button>
                </span>
              );
            })}
            {!assigneesOf(task).length && <span className="px-1 text-muted">nobody</span>}
            <select
              aria-label="Add a person"
              value=""
              className="h-7 rounded-md border border-field bg-panel px-1 text-muted"
              onChange={(e) =>
                e.target.value === "+new"
                  ? void addPerson()
                  : e.target.value && update({ assigneeIds: [...assigneesOf(task), e.target.value] })
              }
            >
              <option value="">+ person</option>
              {people
                .filter((p) => !assigneesOf(task).includes(p.id))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              <option value="+new">+ New person…</option>
            </select>
          </div>
        </Field>
      )}

      <Field label="Tags">
        <div className="flex flex-wrap items-center gap-1.5">
          {task.tagIds.map((tid) => (
            <span key={tid} className="flex items-center gap-1 rounded-full bg-chip px-2 py-0.5">
              #{tags.find((t) => t.id === tid)?.name ?? "?"}
              <button
                type="button"
                aria-label="Remove tag"
                className="text-muted hover:text-ink"
                onClick={() => update({ tagIds: task.tagIds.filter((x) => x !== tid) })}
              >
                ✕
              </button>
            </span>
          ))}
          <TagAdder tags={tags} onAdd={(n) => void addTag(n)} />
        </div>
      </Field>

      {!found && (
        <Field label="Depends on">
          <div className="flex flex-col gap-1.5">
            {incoming.map((d) => (
              <DepRow key={d.id} d={d} name={label(d.predId)} m={m} bad={violations.some((v) => v.depId === d.id)} />
            ))}
            <AddDep
              // Routines link to routines, one-time tasks to one-time tasks.
              options={s.ordered
                .filter((r) => r.task.id !== task.id && daily.has(r.task.id) === daily.has(task.id))
                .map((r) => ({ id: r.task.id, label: label(r.task.id) }))}
              onAdd={(predId) => onLink(predId, task.id)}
            />
          </div>
        </Field>
      )}

      {outgoing.length > 0 && (
        <Field label="Followed by">
          <div className="flex flex-col gap-1.5">
            {outgoing.map((d) => (
              <div key={d.id} className="flex items-center gap-2 rounded-md border border-line px-2 py-1.5">
                <span className="flex-1 truncate">{label(d.succId)}</span>
                <span className="font-semibold">{d.type}</span>
                {d.lagMin !== 0 && (
                  <span className="text-muted">
                    {d.lagMin > 0 ? "+" : "−"}
                    {formatDuration(Math.abs(d.lagMin))}
                  </span>
                )}
              </div>
            ))}
          </div>
        </Field>
      )}

      {violations.map((v) => (
        <Warn key={v.depId}>
          Starts {formatDuration(v.by)} before {label(v.predId)} allows ({v.type}). Manual tasks are not moved — drag it
          or switch to Auto.
        </Warn>
      ))}
      {overlaps.map((o) => (
        <Warn key={`${o.a}${o.b}`}>
          {people.find((p) => p.id === o.personId)?.name ?? "This person"} has two tasks at once:{" "}
          {label(o.a === task.id ? o.b : o.a)}, {fmtWhen(o.from, tz, ref)}–{fmtWhen(o.to, tz, ref)}. Shown only, nothing
          is moved.
        </Warn>
      ))}

      {!summary && (
        <Checklist
          items={task.checklist}
          template={routine}
          onChange={(checklist) => {
            const all = checklist.length > 0 && checklist.every((c) => c.done);
            const wasAll = task.checklist.length > 0 && task.checklist.every((c) => c.done);
            // Ticking the last item marks the task done; unticking one undoes that.
            const doneAt =
              routine || all === wasAll
                ? undefined
                : all
                  ? Math.floor(Date.now() / 60000)
                  : task.doneAt != null
                    ? null
                    : undefined;
            update(doneAt === undefined ? { checklist } : { checklist, doneAt });
          }}
        />
      )}

      {!summary && !routine && task.kind !== "milestone" && (
        <AmountField key={task.id} task={task} s={s} update={update} />
      )}

      {!routine && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={task.doneAt != null}
            onChange={(e) => update({ doneAt: e.target.checked ? Math.floor(Date.now() / 60000) : null })}
          />
          Done
        </label>
      )}

      <Field label="Notes">
        <textarea
          key={task.id}
          defaultValue={task.notes.replace(/<[^>]+>/g, "")}
          rows={3}
          onBlur={(e) => e.target.value !== task.notes && update({ notes: e.target.value })}
          className="rounded-md border border-field p-2 focus:border-accent focus:outline-none"
        />
      </Field>

      {!summary && !routine && task.kind !== "milestone" && (
        <TimeSection s={s} taskId={task.id} task={task} people={people} logs={logs} ensure={ensure} />
      )}

      <Button variant="ghost" className="self-start text-now hover:text-now" onClick={() => onDelete(task.id)}>
        Delete task
      </Button>
    </Panel>
  );
}

/** Actual time: timer, "+ Log time" and the list of logs. */
function TimeSection(props: {
  s: Scheduled;
  taskId: string;
  task: Task;
  people: Person[];
  logs: LogMutations;
  ensure: (id: string) => Promise<string>;
}) {
  const { s, taskId, logs, ensure } = props;
  const tz = s.data.project.timezone;
  const now = useNow(15_000);
  const task = props.task;
  const mine = s.data.logs.filter((l) => l.taskId === taskId);
  const running = mine.find((l) => l.endedAt == null);
  const sec = useSeconds(!!running);
  const me = props.people.find((p) => p.isSelf);
  // The timer runs for me when I'm on the task, else for its lead.
  const who = task && me && assigneesOf(task).includes(me.id) ? me.id : (task?.assigneeId ?? me?.id ?? null);
  const total = mine.reduce((a, l) => a + Math.max(0, (l.endedAt ?? now) - l.startedAt), 0);
  const [adding, setAdding] = useState(false);
  const name = (id: string | null) => props.people.find((p) => p.id === id)?.name ?? "";

  return (
    <Field label="Actual time">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          {running ? (
            <Button variant="primary" onClick={() => logs.stop.mutate({ id: running.id })}>
              ■ Stop {fmtElapsed(sec - running.startedAt * 60)}
            </Button>
          ) : (
            <Button onClick={async () => logs.start.mutate({ taskId: await ensure(taskId), personId: who })}>
              ▶ Start timer
            </Button>
          )}
          <Button variant="ghost" onClick={() => setAdding((a) => !a)}>
            + Log time
          </Button>
          <span className="ml-auto text-muted" title="Logged in total">
            {formatDuration(total)}
            {task ? ` / ${formatDuration(task.durationMin)}` : ""}
          </span>
        </div>
        {adding && (
          <LogForm
            tz={tz}
            now={now}
            planned={task?.durationMin ?? 0}
            people={props.people}
            who={who}
            onCancel={() => setAdding(false)}
            parse={(v) => {
              const at = parseQuickAdd(`x !${v.trim()}`).at;
              return at ? resolveAt(at, now, tz) : null;
            }}
            onAdd={async (startedAt, endedAt, personId) => {
              logs.add.mutate({ taskId: await ensure(taskId), personId, startedAt, endedAt });
              setAdding(false);
            }}
          />
        )}
        {mine.map((l) => (
          <div key={l.id} className="flex items-center gap-2 text-xs">
            <span className="tabular-nums">
              {fmtWhen(l.startedAt, tz, now)}–{l.endedAt == null ? "now" : fmtWhen(l.endedAt, tz, l.startedAt)}
            </span>
            <span className="text-muted">{formatDuration(Math.max(0, (l.endedAt ?? now) - l.startedAt))}</span>
            <span className="truncate text-muted">{name(l.personId)}</span>
            <button
              type="button"
              aria-label="Delete log"
              className="ml-auto text-muted hover:text-now"
              onClick={() => logs.remove.mutate(l.id)}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </Field>
  );
}

/**
 * Logging time already spent: "just now" chips (the last 15m…, ending now), or a
 * date with From / To (and duration chips), or typed text ("9:00-9:40", "9:00 40m").
 */
function LogForm(props: {
  parse: (v: string) => { start: number; durationMin: number | null } | null;
  onAdd: (start: number, end: number, personId: string | null) => void;
  onCancel: () => void;
  tz: string;
  now: number;
  /** The task's planned length: offered as a chip and the default span. */
  planned: number;
  people: Person[];
  who: string | null;
}) {
  const { tz, now } = props;
  const pad = (n: number) => String(n).padStart(2, "0");
  const ymd = (t: number) => {
    const p = localParts(t, tz);
    return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  };
  const hm = (t: number) => {
    const p = localParts(t, tz);
    return `${pad(p.hour)}:${pad(p.minute)}`;
  };
  const end0 = Math.round(now / 5) * 5;
  const span0 = props.planned > 0 ? props.planned : 30;
  const [date, setDate] = useState(ymd(end0 - span0));
  const [from, setFrom] = useState(hm(end0 - span0));
  const [to, setTo] = useState(hm(end0));
  const [person, setPerson] = useState(props.who ?? "");
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const at = (d: string, t: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    const h = /^(\d{1,2}):(\d{2})$/.exec(t);
    return m && h ? zonedEpoch(+(m[1] ?? 0), +(m[2] ?? 0), +(m[3] ?? 0), +(h[1] ?? 0), +(h[2] ?? 0), tz) : null;
  };
  const start = at(date, from);
  let end = at(date, to);
  // A To earlier than From runs past midnight.
  if (start != null && end != null && end <= start) end += 1440;
  const span = start != null && end != null ? end - start : null;
  const who = person || null;

  const add = (a: number, b: number) => {
    if (b <= a) return setErr("The end must be after the start.");
    props.onAdd(a, b, who);
  };
  const fromText = () => {
    const v = text.trim();
    const m = v.match(/^(.*?)\s+(\S+)$/);
    let r = props.parse(v);
    let dur = r?.durationMin ?? null;
    if ((!r || dur == null) && m?.[1] && m[2]) {
      const d = parseDuration(m[2]);
      const r2 = props.parse(m[1]);
      if (d != null && r2) {
        r = r2;
        dur = d;
      }
    }
    if (!r || dur == null || dur <= 0) return setErr("Use 9:00-9:40, sat 9:00-9:40 or 9:00 40m.");
    add(r.start, r.start + dur);
  };
  const chip = "rounded-full bg-chip px-2 py-0.5 text-xs text-muted hover:bg-accent-soft hover:text-ink";
  const field = "h-8 rounded-md border border-field bg-panel px-2 tabular-nums focus:border-accent focus:outline-none";
  const durs = [...new Set([5, 15, 30, 60, props.planned].filter((d) => d > 0))].sort((a, b) => a - b);

  return (
    <fieldset
      aria-label="Log time"
      className="flex flex-col gap-2 rounded-md border border-line p-2"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") props.onCancel();
      }}
    >
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-xs text-muted">Just now, the last</span>
        {durs.map((d) => (
          <button key={d} type="button" className={chip} onClick={() => add(now - d, now)}>
            {formatDuration(d)}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          type="date"
          aria-label="Log date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className={field}
        />
        <input type="time" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} className={field} />
        <span className="text-muted">–</span>
        <input type="time" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} className={field} />
        <span className="text-xs text-muted">{span != null ? formatDuration(span) : ""}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-xs text-muted">Lasted</span>
        {durs.map((d) => (
          <button
            key={d}
            type="button"
            className={chip}
            title="Sets To from From"
            onClick={() => start != null && setTo(hm(start + d))}
          >
            {formatDuration(d)}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {props.people.length > 1 && (
          <select
            aria-label="Logged for"
            value={person}
            onChange={(e) => setPerson(e.target.value)}
            className="h-8 rounded-md border border-field bg-panel px-1"
          >
            <option value="">— nobody —</option>
            {props.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <Button
          size="sm"
          variant="primary"
          disabled={start == null || end == null}
          onClick={() => start != null && end != null && add(start, end)}
        >
          Add {span != null ? formatDuration(span) : ""}
        </Button>
        <Button size="sm" onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
      <input
        aria-label="Time spent"
        placeholder="or type: 9:00-9:40, 9:00 40m, sat 9:00-9:40"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setErr(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") fromText();
        }}
        className={field}
      />
      {err && <div className="text-xs text-warn-fg">{err}</div>}
    </fieldset>
  );
}

const PANEL = { min: 260, max: 640, initial: 300 };

function Panel({ children }: { children: ReactNode }) {
  const width = useUi((u) => Math.min(PANEL.max, Math.max(PANEL.min, u.inspectorWidth || PANEL.initial)));
  const setWidth = (w: number) =>
    useUi.getState().set({ inspectorWidth: Math.round(Math.min(PANEL.max, Math.max(PANEL.min, w))) });
  return (
    <aside
      aria-label="Task details"
      style={{ width }}
      className="relative flex shrink-0 flex-col border-l border-line bg-panel"
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a focusable, draggable splitter is the WAI-ARIA window-splitter pattern; <hr> can't be one */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize details panel"
        aria-valuenow={width}
        aria-valuemin={PANEL.min}
        aria-valuemax={PANEL.max}
        tabIndex={0}
        title="Drag to resize · double-click to reset"
        onPointerDown={(e) => {
          e.preventDefault();
          const x0 = e.clientX;
          const w0 = width;
          // The panel's left edge: dragging left makes it wider.
          const move = (ev: PointerEvent) => setWidth(w0 - (ev.clientX - x0));
          const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            document.body.style.cursor = "";
          };
          document.body.style.cursor = "col-resize";
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up);
        }}
        onDoubleClick={() => setWidth(PANEL.initial)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          e.stopPropagation();
          setWidth(width + (e.key === "ArrowLeft" ? 16 : -16));
        }}
        className="group absolute top-0 bottom-0 -left-1.5 z-10 flex w-3 cursor-col-resize justify-center outline-none"
      >
        <span className="h-full w-0.5 bg-transparent group-hover:bg-accent group-focus-visible:bg-accent" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4">{children}</div>
    </aside>
  );
}

/**
 * A planned amount: the tracker first, whose
 * unit it takes (and changes with it), then how much; No tracker, or a tracker
 * without a unit, gives a unit box. ✕ takes the plan and the tracker away. The
 * actual so far is the sum of the task's entries ("180 / 200 ml"). A tracker
 * that records spans also takes the task's timer (one entry for both).
 */
function AmountField({ task, s, update }: { task: Task; s: Scheduled; update: (p: TaskPatch) => void }) {
  const trackers = useTrackers().data ?? [];
  const [amount, setAmount] = useState(task.planAmount != null ? String(task.planAmount) : "");
  const [unit, setUnit] = useState(task.planUnit ?? "");
  useEffect(() => {
    setAmount(task.planAmount != null ? String(task.planAmount) : "");
    setUnit(task.planUnit ?? "");
  }, [task.planAmount, task.planUnit]);
  const tracker = trackers.find((t) => t.id === task.trackerId);
  const actual = sumEntries(
    (s.data.amounts ?? []).filter((e) => e.taskId === task.id),
    0,
  ).amounts;
  const save = (a: string, typed: string, trackerId = task.trackerId ?? null) => {
    const n = a.trim() === "" ? null : Number(a.replace(",", "."));
    if (n != null && !Number.isFinite(n)) return toast("The planned amount is a number.");
    // A tracker's unit is the unit (with no amount yet, the store keeps no unit).
    const u = trackers.find((t) => t.id === trackerId)?.unit || typed;
    if (n === (task.planAmount ?? null) && u === (task.planUnit ?? "") && trackerId === (task.trackerId ?? null))
      return;
    update({ planAmount: n, planUnit: u, trackerId });
  };
  const pickTracker = (id: string) => {
    const t = trackers.find((x) => x.id === id);
    // The tracker's unit; a tracker without one keeps a unit typed by hand, not the last tracker's.
    const u = t?.unit || (tracker?.unit ? "" : unit);
    setUnit(u);
    save(amount, u, t?.id ?? null);
  };
  const clear = () => {
    setAmount("");
    setUnit("");
    update({ planAmount: null, planUnit: "", trackerId: null });
  };
  const got = actual[task.planUnit ?? ""];
  const has = task.planAmount != null || !!task.trackerId || !!task.planUnit;
  return (
    <Field label="Planned amount">
      <div className="flex items-center gap-1.5">
        <select
          aria-label="Tracker"
          title="The tracker its amounts are entries of"
          value={task.trackerId ?? ""}
          onChange={(e) => pickTracker(e.target.value)}
          className="h-7 min-w-0 max-w-[45%] rounded-md border border-field bg-panel px-1"
        >
          <option value="">No tracker</option>
          {trackers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.icon} {t.name}
            </option>
          ))}
        </select>
        <input
          aria-label="Planned amount"
          inputMode="decimal"
          placeholder="—"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          onBlur={() => save(amount, unit)}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className="h-7 w-16 rounded-md border border-field px-2 focus:border-accent focus:outline-none"
        />
        {tracker?.unit ? (
          <span className="text-muted" data-testid="amount-unit">
            {tracker.unit}
          </span>
        ) : (
          <input
            aria-label="Unit"
            placeholder="unit"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            onBlur={() => save(amount, unit)}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            className="h-7 w-14 rounded-md border border-field px-2 focus:border-accent focus:outline-none"
          />
        )}
        {has && (
          <Button variant="ghost" size="icon" aria-label="Remove the planned amount" title="Remove" onClick={clear}>
            <X size={14} aria-hidden />
          </Button>
        )}
      </div>
      {(task.planAmount != null || Object.keys(actual).length > 0) && (
        <span className="text-[12px] text-muted" data-testid="amount-actual">
          {task.planAmount != null
            ? `${Math.round((got ?? 0) * 100) / 100} / ${task.planAmount} ${task.planUnit ?? ""}`.trim()
            : formatAmounts(actual)}{" "}
          so far
        </span>
      )}
      {tracker && tracker.kind !== "moment" && (
        <span className="text-[12px] text-muted">The timer logs it as {tracker.name}.</span>
      )}
    </Field>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-[11px] text-muted">{label}</span>
      {children}
    </div>
  );
}

function Warn({ children }: { children: ReactNode }) {
  return <div className="rounded-md bg-warn-bg px-2.5 py-2 text-xs text-warn-fg">{children}</div>;
}

const whenCls =
  "flex h-8 w-full min-w-0 items-center truncate rounded-md border border-field bg-panel px-2 text-left tabular-nums hover:border-accent";

function TextInput(props: {
  value: string;
  onCommit: (v: string) => void;
  disabled?: boolean;
  big?: boolean;
  placeholder?: string;
}) {
  return (
    <input
      key={props.value}
      defaultValue={props.value}
      placeholder={props.placeholder}
      disabled={props.disabled}
      onBlur={(e) => e.target.value !== props.value && props.onCommit(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.currentTarget.value = props.value;
          e.currentTarget.blur();
        }
      }}
      className={cn(
        "h-8 w-full min-w-0 rounded-md border border-field px-2 focus:border-accent focus:outline-none disabled:border-line disabled:bg-ground disabled:text-muted",
        props.big && "h-9 text-[15px] font-semibold",
      )}
    />
  );
}

function Segmented(props: { value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <div className="flex gap-0.5 rounded-md bg-chip p-0.5">
      {props.options.map((o) => (
        <button
          key={o}
          type="button"
          aria-pressed={o === props.value}
          onClick={() => o !== props.value && props.onChange(o)}
          className={cn(
            "rounded px-2.5 py-1",
            o === props.value ? "bg-panel font-semibold shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-muted",
          )}
        >
          {o.charAt(0).toUpperCase() + o.slice(1)}
        </button>
      ))}
    </div>
  );
}

function DepRow({ d, name, m, bad }: { d: Dependency; name: string; m: Mut; bad: boolean }) {
  return (
    <div className={cn("flex items-center gap-1.5 rounded-md border px-2 py-1", bad ? "border-now" : "border-line")}>
      <span className="flex-1 truncate">{name}</span>
      <select
        aria-label="Link type"
        value={d.type}
        onChange={(e) => m.updateDep.mutate({ id: d.id, patch: { type: e.target.value as DepType } })}
        className="rounded border border-line bg-panel text-xs"
      >
        {DEP_TYPES.map((t) => (
          <option key={t}>{t}</option>
        ))}
      </select>
      <input
        aria-label="Lag"
        key={d.lagMin}
        defaultValue={
          d.lagMin === 0 ? "" : `${d.lagMin < 0 ? "-" : ""}${formatDuration(Math.abs(d.lagMin)).replace(" ", "")}`
        }
        placeholder="+0m"
        onBlur={(e) => {
          const v = e.target.value.trim();
          const neg = v.startsWith("-");
          const min = v === "" ? 0 : parseDuration(v.replace(/^[+-]/, ""));
          if (min != null && (neg ? -min : min) !== d.lagMin)
            m.updateDep.mutate({ id: d.id, patch: { lagMin: neg ? -min : min } });
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        className="w-12 rounded border border-line px-1 text-xs"
      />
      <button
        type="button"
        aria-label="Remove link"
        className="text-muted hover:text-ink"
        onClick={() => m.removeDep.mutate(d.id)}
      >
        ✕
      </button>
    </div>
  );
}

function AddDep({ options, onAdd }: { options: { id: string; label: string }[]; onAdd: (id: string) => void }) {
  return (
    <select
      aria-label="Add a predecessor"
      value=""
      onChange={(e) => e.target.value && onAdd(e.target.value)}
      className="h-8 rounded-md border border-dashed border-field bg-panel px-2 text-muted"
    >
      <option value="">+ Add predecessor (finish → start)…</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function TagAdder({ tags, onAdd }: { tags: Tag[]; onAdd: (name: string) => void }) {
  const [v, setV] = useState("");
  return (
    <>
      <input
        list="kedo-tags"
        aria-label="Add tag"
        placeholder="+ tag"
        value={v}
        onChange={(e) => {
          const value = e.target.value;
          // Picking an existing tag from the list adds it at once, like picking a
          // person; Enter is only needed for a new tag typed in.
          const picked =
            (e.nativeEvent as InputEvent).inputType === "insertReplacementText" ||
            !(e.nativeEvent as InputEvent).inputType;
          if (picked && tags.some((t) => t.name === value)) {
            onAdd(value);
            setV("");
          } else setV(value);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && v.trim()) {
            onAdd(v);
            setV("");
          }
        }}
        className="h-6 w-20 rounded-full border border-dashed border-field px-2 text-xs focus:border-accent focus:outline-none"
      />
      <datalist id="kedo-tags">
        {tags.map((t) => (
          <option key={t.id} value={t.name} />
        ))}
      </datalist>
    </>
  );
}

const REPEAT_PRESETS = [
  { value: "", label: "Never" },
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Weekdays (Mon–Fri)" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
] as const;

/**
 * Repeat rule of a routine, a former routine, or a fixed-start task (making it
 * a routine): common choices in a list, anything else as text (Custom…).
 */
function RepeatField({
  task,
  tz,
  onChange,
  onResume,
}: {
  task: Task;
  tz: string;
  onChange: (repeat: string | null) => void;
  onResume: () => void;
}) {
  const value = task.repeat ?? "";
  const preset = REPEAT_PRESETS.some((p) => p.value === value);
  const [custom, setCustom] = useState(!preset);
  const rule = task.repeat ? parseRepeat(task.repeat) : null;
  return (
    <Field label="Repeat">
      <select
        aria-label="Repeat"
        className="h-8 rounded-md border border-field bg-panel px-2"
        value={
          custom
            ? "custom"
            : task.repeat && task.repeatUntil && task.repeatUntil < localDate(Math.floor(Date.now() / 60000), tz)
              ? ""
              : value
        }
        onChange={(e) => {
          if (e.target.value === "custom") return setCustom(true);
          setCustom(false);
          onChange(e.target.value || null);
        }}
      >
        {REPEAT_PRESETS.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
        <option value="custom">Custom…</option>
      </select>
      {custom && (
        <TextInput
          value={value}
          placeholder="every 5d · mon,wed,fri · every 2w · 每周一三五"
          onCommit={(v) => {
            if (!v.trim()) return onChange(null);
            const r = parseRepeat(v);
            if (r) onChange(formatRepeat(r));
            else toast(`Can't read “${v}”. Try every 5d, every 2w, mon,wed,fri or monthly.`);
          }}
        />
      )}
      {rule && task.pinnedStart != null && (
        <div className="text-xs text-muted">
          {describeRepeat(rule)} at {fmtWhen(task.pinnedStart, tz, task.pinnedStart)}
          {task.repeatUntil ? `, until ${task.repeatUntil}` : ""}.
          {task.repeatUntil && (
            <button type="button" className="ml-1 text-accent hover:underline" onClick={onResume}>
              Keep repeating
            </button>
          )}
        </div>
      )}
    </Field>
  );
}

/** Items to tick off. On a routine they are the template (ticked on each occurrence). */
function Checklist({
  items,
  template,
  onChange,
}: {
  items: ChecklistItem[];
  template: boolean;
  onChange: (items: ChecklistItem[]) => void;
}) {
  const [draft, setDraft] = useState("");
  // Local copy so a tick shows at once; the saved list replaces it when it arrives.
  const [local, setLocal] = useState(items);
  // Only when the list's content changes: a routine's day not stored yet is
  // recomputed on every render, and resetting then would undo a tick in flight.
  const saved = JSON.stringify(items);
  useEffect(() => setLocal(JSON.parse(saved) as ChecklistItem[]), [saved]);
  const change = (next: ChecklistItem[]) => {
    setLocal(next);
    onChange(next);
  };
  const done = local.filter((c) => c.done).length;
  return (
    <Field label={local.length && !template ? `Checklist ${done}/${local.length}` : "Checklist"}>
      <ul className="flex flex-col gap-0.5">
        {local.map((c, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: items have no ids; text can repeat
          <li key={i} className="group flex items-center gap-2">
            {!template && (
              <input
                type="checkbox"
                aria-label={c.text}
                checked={c.done}
                onChange={(e) => change(local.map((x, j) => (j === i ? { ...x, done: e.target.checked } : x)))}
              />
            )}
            {template && (
              <span className="text-muted" title="Each day gets this item; tick it on a day">
                •
              </span>
            )}
            <span className={cn("flex-1", c.done && !template && "text-muted line-through")}>{c.text}</span>
            <button
              type="button"
              aria-label={`Remove ${c.text}`}
              className="text-muted opacity-0 group-hover:opacity-100 hover:text-ink"
              onClick={() => change(local.filter((_, j) => j !== i))}
            >
              ✕
            </button>
          </li>
        ))}
      </ul>
      {template && local.length > 0 && (
        <div className="text-[11px] text-muted">Each day gets these. To tick them, click a day's bar.</div>
      )}
      <input
        aria-label="Add checklist item"
        placeholder="+ Add item"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key !== "Enter" || !draft.trim()) return;
          change([...local, { text: draft.trim(), done: false }]);
          setDraft("");
        }}
        className="h-7 rounded-md border border-transparent px-1 hover:border-line focus:border-accent focus:outline-none"
      />
    </Field>
  );
}
