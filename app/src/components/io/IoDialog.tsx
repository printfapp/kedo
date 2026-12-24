// Import / Export: the project as *.kedo.yaml (or JSON with the same schema),
// CSV (the task grid) and ICS (calendar). Import shows every problem with its
// path, then a preview of the changes, and applies nothing until confirmed.

import {
  dayDelta,
  diffPlan,
  formatLocal,
  type ImportDiff,
  parsePlan,
  planObject,
  projectToPlan,
  shiftPlanDoc,
  stringifyPlan,
  tasksToCsv,
  tasksToIcs,
  zonedEpoch,
} from "@kedo/core";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { generateNKeysBetween } from "fractional-indexing";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { addons } from "@/lib/addons";
import { inFile, kedo, qk, usePeople, workspaceName } from "@/lib/kedo";
import { useMovable } from "@/lib/movable";
import { personColor } from "@/lib/ops";
import { projectKey, useProjectData, useScheduled, useTags } from "@/lib/project";
import { saveText } from "@/lib/save";
import { toast } from "@/lib/store";
import { cn } from "@/lib/utils";

type Tab = "export" | "import";
const sortKeys = (n: number) => generateNKeysBetween(null, null, n);

export function IoDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const move = useMovable(ref, "import-export");
  const [tab, setTab] = useState<Tab>("export");
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="Import and export"
      onClose={onClose}
      onKeyDown={(e) => e.stopPropagation()}
      className="m-auto flex max-h-[90vh] w-[760px] max-w-[95vw] flex-col rounded-xl bg-panel p-0 text-[13px] text-ink shadow-[0_12px_40px_rgba(20,24,31,.18)] backdrop:bg-black/20"
    >
      <div {...move} className="flex cursor-move items-center gap-3 border-b border-line px-4 py-3 select-none">
        <b className="text-[15px]">Import / Export</b>
        <div className="flex gap-0.5 rounded-md bg-chip p-0.5">
          {(["export", "import"] as const).map((x) => (
            <button
              key={x}
              type="button"
              aria-pressed={x === tab}
              onClick={() => setTab(x)}
              className={cn("rounded px-2.5 py-0.5", x === tab ? "bg-panel font-semibold shadow-sm" : "text-muted")}
            >
              {x === "export" ? "Export" : "Import"}
            </button>
          ))}
        </div>
        <Button size="sm" variant="ghost" className="ml-auto" aria-label="Close" onClick={() => ref.current?.close()}>
          ✕
        </Button>
      </div>
      {tab === "export" ? (
        <ExportPane projectId={projectId} />
      ) : (
        <ImportPane
          projectId={projectId}
          done={() => {
            ref.current?.close();
            onClose();
          }}
        />
      )}
    </dialog>
  );
}

const fileStem = (name: string) =>
  name
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|]+/g, "")
    .trim()
    .replace(/\s+/g, "-") || "project";

function useSnapshot(projectId: string) {
  const { data } = useProjectData(projectId);
  const { data: people } = usePeople();
  const { data: tags } = useTags();
  const s = useScheduled(data, {});
  return data && people && tags && s ? { data, people, tags, s } : null;
}

// ---------- export ----------

function ExportPane({ projectId }: { projectId: string }) {
  const snap = useSnapshot(projectId);
  const qc = useQueryClient();
  const Share = addons.ProjectShare;
  const out = useMemo(() => {
    if (!snap) return null;
    const { data, people, tags, s } = snap;
    const { doc, newKeys } = projectToPlan({ ...data, people, tags });
    const flat = {
      tasks: s.ordered.map((r) => r.task),
      deps: data.deps,
      times: s.result?.times ?? new Map(),
      wbs: s.wbs,
      people,
      tags,
      timezone: data.project.timezone,
    };
    return { doc, newKeys, flat, yaml: stringifyPlan(doc), name: fileStem(data.project.name) };
  }, [snap]);

  if (!snap || !out) return <div className="p-6 text-muted">Loading…</div>;

  /** Keys handed out by this export are saved, so re-importing the file updates these tasks. */
  const saveKeys = async () => {
    if (!out.newKeys.size) return;
    await kedo.setTaskKeys(out.newKeys);
    await qc.invalidateQueries({ queryKey: projectKey(projectId) });
  };
  const run = async (f: () => unknown, msg?: string) => {
    try {
      await saveKeys();
      await f();
      if (msg) toast(msg);
    } catch (e) {
      toast(`Export failed: ${(e as Error).message}`);
    }
  };

  return (
    <div className="flex min-h-0 flex-col gap-3 overflow-auto p-4">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          onClick={() => run(() => saveText(`${out.name}.kedo.yaml`, out.yaml, "application/yaml"))}
        >
          Download .kedo.yaml
        </Button>
        <Button onClick={() => run(() => navigator.clipboard.writeText(out.yaml), "Copied the YAML.")}>
          Copy YAML
        </Button>
        <Button
          onClick={() =>
            run(() =>
              saveText(
                `${out.name}.kedo.json`,
                `${JSON.stringify(planObject(out.doc), null, 2)}\n`,
                "application/json",
              ),
            )
          }
        >
          JSON
        </Button>
        <Button onClick={() => run(() => saveText(`${out.name}.csv`, tasksToCsv(out.flat), "text/csv"))}>CSV</Button>
        <Button
          onClick={() =>
            run(() =>
              saveText(
                `${out.name}.ics`,
                tasksToIcs({
                  ...out.flat,
                  projectName: snap.data.project.name,
                  now: Math.floor(Date.now() / 60000),
                }),
                "text/calendar",
              ),
            )
          }
          title="Scheduled tasks as calendar events (Google Calendar, Apple Calendar, Outlook)"
        >
          ICS
        </Button>
      </div>
      <textarea
        readOnly
        aria-label="YAML"
        value={out.yaml}
        className="min-h-64 flex-1 resize-none rounded-md border border-line bg-ground p-3 font-mono text-xs"
      />
      <p className="text-xs text-muted">
        Edit the file and import it again to update this project: tasks are matched by their <code>id</code>.
      </p>
      {Share && <Share project={snap.data.project} />}
    </div>
  );
}

// ---------- import ----------

function ImportPane({ projectId, done }: { projectId: string; done: () => void }) {
  const snap = useSnapshot(projectId);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  // New project by default, so nothing in the open project changes by accident.
  const [target, setTarget] = useState<"this" | "new">("new");
  const [deleteMissing, setDeleteMissing] = useState(true);
  const [busy, setBusy] = useState(false);

  const read = useMemo(() => (text.trim() ? parsePlan(text) : null), [text]);
  // "Start on": the whole plan moved to start on another day (fixed starts, done
  // dates and routine dates keep their times of day), e.g. a copy for tomorrow.
  const fileStart = read?.doc?.project.startAt ?? null;
  const fileTz = read?.doc?.project.timezone ?? "UTC";
  const [startOn, setStartOn] = useState("");
  const fileDay = fileStart == null ? "" : formatLocal(fileStart, fileTz).slice(0, 10);
  const shiftBy =
    fileStart != null && startOn && startOn !== fileDay
      ? dayDelta(
          fileStart,
          zonedEpoch(...(startOn.split("-").map(Number) as [number, number, number]), 12, 0, fileTz),
          fileTz,
        )
      : 0;
  const parsed = useMemo(
    () => (read?.doc && shiftBy ? { ...read, doc: shiftPlanDoc(read.doc, shiftBy) } : read),
    [read, shiftBy],
  );
  const diff = useMemo<ImportDiff | null>(() => {
    if (!snap || !parsed?.doc) return null;
    const { data, people, tags } = snap;
    return target === "this"
      ? diffPlan(parsed.doc, { ...data, people, tags }, sortKeys)
      : diffPlan(parsed.doc, { project: parsed.doc.project, tasks: [], deps: [], people, tags }, sortKeys);
  }, [snap, parsed, target]);

  const lostLogs = useMemo(() => {
    if (!snap || !diff || target !== "this" || !deleteMissing) return 0;
    const gone = new Set(diff.remove.map((r) => r.id));
    return snap.data.logs.filter((l) => gone.has(l.taskId)).length;
  }, [snap, diff, target, deleteMissing]);

  const apply = async () => {
    if (!diff || !parsed?.doc) return;
    setBusy(true);
    try {
      let pid = projectId;
      if (target === "new") {
        const p = await kedo.createProject(parsed.doc.project);
        pid = p.id;
      }
      const r = await kedo.applyImport(pid, diff, { deleteMissing, personColor });
      // A new file's first project (named after the file), still empty and the only one: the
      // import takes its place rather than leaving it behind.
      if (target === "new" && snap && inFile && snap.data.project.name === workspaceName) {
        const all = await kedo.listProjects();
        if (all.length === 2 && !snap.data.tasks.length && !snap.data.logs.length) await kedo.deleteProject(projectId);
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: projectKey(pid) }),
        qc.invalidateQueries({ queryKey: qk.projects }),
        qc.invalidateQueries({ queryKey: qk.people }),
        qc.invalidateQueries({ queryKey: qk.tags }),
      ]);
      toast(`Imported: ${r.created} added, ${r.updated} changed, ${r.deleted} deleted.`);
      done();
      if (pid !== projectId) void navigate({ to: "/p/$projectId/$view", params: { projectId: pid, view: "gantt" } });
    } catch (e) {
      toast(`Import failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const removing = target === "this" && deleteMissing ? (diff?.remove ?? []) : [];
  const nothing =
    diff && (target === "new" ? diff.create.length === 0 : diff.empty || (!removing.length && isOnlyRemoval(diff)));

  return (
    <div className="flex min-h-0 flex-col gap-3 overflow-auto p-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="cursor-pointer rounded-md border border-line px-3 py-1.5 hover:bg-ground">
          Choose file…
          <input
            type="file"
            accept=".yaml,.yml,.json,text/yaml,application/json"
            className="sr-only"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) setText(await f.text());
              e.target.value = "";
            }}
          />
        </label>
        <span className="text-muted">or paste below</span>
        <fieldset className="ml-auto flex gap-0.5 rounded-md border border-line p-0.5">
          <legend className="sr-only">Import into</legend>
          {(
            [
              ["this", "Update this project"],
              ["new", "New project"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={target === id}
              onClick={() => setTarget(id)}
              className={cn("rounded px-2 py-0.5", target === id ? "bg-chip text-ink" : "text-muted")}
            >
              {label}
            </button>
          ))}
        </fieldset>
      </div>
      <textarea
        aria-label="Plan text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={
          "kedo: 1\nproject: My plan\nstart: 2026-12-12 09:00\ntasks:\n  - { id: first, name: First task, dur: 30m }"
        }
        spellCheck={false}
        className="min-h-48 resize-y rounded-md border border-line p-3 font-mono text-xs outline-none focus:border-accent"
      />

      {parsed && parsed.issues.length > 0 && (
        <section aria-label="Problems" className="rounded-md border border-now/40 bg-bad-bg p-3">
          <div className="mb-1 font-semibold text-now">
            {parsed.issues.length} problem(s) — nothing is imported until they are fixed:
          </div>
          <ul className="flex flex-col gap-0.5 font-mono text-xs">
            {parsed.issues.map((i) => (
              <li key={`${i.path}:${i.message}`}>
                {i.path && <b>{i.path}: </b>}
                {i.message}
              </li>
            ))}
          </ul>
        </section>
      )}

      {diff && (
        <section aria-label="Preview" className="flex flex-col gap-2 rounded-md border border-line p-3">
          <div className="font-semibold">
            {target === "new" ? `New project “${diff.project.name}”` : "Changes to this project"}
          </div>
          {fileStart != null && (
            <label className="flex flex-wrap items-center gap-1.5">
              Start on
              <input
                type="date"
                aria-label="Start on"
                value={startOn || fileDay}
                onChange={(e) => setStartOn(e.target.value)}
                className="h-7 rounded-md border border-line px-1.5"
              />
              <span className="text-xs text-muted">
                {shiftBy
                  ? `Everything moves ${shiftBy > 0 ? "+" : "−"}${Math.abs(shiftBy)} day(s), keeping times of day.`
                  : "The day in the file; pick another to move the whole plan."}
              </span>
            </label>
          )}
          <Summary diff={diff} target={target} removing={removing.length} />
          {target === "this" && diff.remove.length > 0 && (
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={deleteMissing} onChange={(e) => setDeleteMissing(e.target.checked)} />
              Delete the {diff.remove.length} task(s) that are not in the file
            </label>
          )}
          {lostLogs > 0 && (
            <div className="text-warn-fg">{lostLogs} time log(s) on the deleted tasks will be deleted too.</div>
          )}
          <Details diff={diff} target={target} removing={removing} />
        </section>
      )}

      <div className="flex justify-end gap-2">
        <Button onClick={done}>Cancel</Button>
        <Button variant="primary" disabled={!diff || busy || !!nothing} onClick={apply}>
          {busy ? "Importing…" : target === "new" ? "Create project" : "Apply changes"}
        </Button>
      </div>
    </div>
  );
}

/** True when the only differences are deletions (so turning them off leaves nothing). */
function isOnlyRemoval(d: ImportDiff) {
  return (
    !d.project.changes.length &&
    !d.newPeople.length &&
    !d.newTags.length &&
    !d.create.length &&
    !d.update.length &&
    !d.depsAdd.length &&
    !d.depsUpdate.length &&
    !d.depsRemove.length
  );
}

function Summary({ diff, target, removing }: { diff: ImportDiff; target: "this" | "new"; removing: number }) {
  const links = diff.depsAdd.length + diff.depsUpdate.length + diff.depsRemove.length;
  const parts = [
    diff.create.length && `${diff.create.length} task(s) to add`,
    target === "this" && diff.update.length && `${diff.update.length} to change`,
    removing && `${removing} to delete`,
    links && `${links} link change(s)`,
    diff.newPeople.length && `new people: ${diff.newPeople.join(", ")}`,
    diff.newTags.length && `new tags: ${diff.newTags.map((t) => `#${t}`).join(" ")}`,
    target === "this" && diff.project.changes.length && `project ${diff.project.changes.join(", ")}`,
  ].filter(Boolean);
  return (
    <div data-testid="import-summary">
      {parts.length ? parts.join(" · ") : "Nothing to change: the project already matches the file."}
    </div>
  );
}

function Details({
  diff,
  target,
  removing,
}: {
  diff: ImportDiff;
  target: "this" | "new";
  removing: { id: string; name: string }[];
}) {
  const rows: [string, string, string][] = [
    ...diff.create.map((t): [string, string, string] => ["+", t.name, ""]),
    ...(target === "this" ? diff.update : []).map((u): [string, string, string] => [
      "~",
      u.task.name,
      u.changes.join(", "),
    ]),
    ...removing.map((r): [string, string, string] => ["−", r.name, ""]),
  ];
  if (!rows.length) return null;
  return (
    <ul className="max-h-56 overflow-auto rounded border border-line-soft text-xs">
      {rows.map(([sign, name, what], i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: names can repeat; the list is static per render
        <li key={i} className="flex gap-2 border-b border-line-soft px-2 py-1 last:border-0">
          <span
            className={cn("w-3 font-bold", sign === "+" ? "text-ok-fg" : sign === "−" ? "text-now" : "text-accent")}
          >
            {sign}
          </span>
          <span className="font-medium">{name}</span>
          {what && <span className="text-muted">{what}</span>}
        </li>
      ))}
    </ul>
  );
}
