// Network diagram: tasks as boxes laid out along their links (ELK), parent
// tasks as dashed frames, critical path outlined, links labelled with type and
// lag. Drag from a box's right edge to another box to add an FS link; click
// (or right-click) a link to change its type or lag, Delete removes it.
import "@xyflow/react/dist/style.css";
import type { Dependency, DepType, Person, TaskTimes } from "@kedo/core";
import { formatDuration, isUnscheduled, parseDuration } from "@kedo/core";
import {
  Background,
  BaseEdge,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
  Handle,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
} from "@xyflow/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Inspector } from "@/components/gantt/Inspector";
import { NewTaskDialog } from "@/components/gantt/NewTaskDialog";
import { Button } from "@/components/ui/button";
import { DetailsToggle, SidebarToggle } from "@/components/ui/DetailsToggle";
import { Toast } from "@/components/ui/toast";
import { fmtDur, fmtWhen } from "@/lib/format";
import type { Scheduled } from "@/lib/project";
import { shownBy, useUi } from "@/lib/store";
import { cn } from "@/lib/utils";
import { type ProjectView, useProjectView } from "@/lib/view";
import { layoutNetwork, type Placed } from "./layout";

const DEP_TYPES: DepType[] = ["FS", "SS", "FF", "SF"];
const GREY = "var(--color-faint)";

type TaskData = {
  name: string;
  wbs: string;
  when: string;
  who: string;
  color: string;
  status: string;
  critical: boolean;
  done: boolean;
  bad: boolean;
  milestone: boolean;
};
type GroupData = { label: string; critical: boolean };
type TaskNode = Node<TaskData, "task">;
type GroupNode = Node<GroupData, "frame">;
type DepData = {
  dep: Dependency;
  critical: boolean;
  bad: boolean;
  v: ProjectView;
  names: string;
  onSelect: () => void;
};
type DepEdge = Edge<DepData, "dep">;

export function NetworkView({ projectId }: { projectId: string }) {
  return (
    <ReactFlowProvider>
      <Network projectId={projectId} />
    </ReactFlowProvider>
  );
}

function Network({ projectId }: { projectId: string }) {
  const v = useProjectView(projectId);
  const { isLoading, error, s, people, tags, peopleMap, derived, m, logs, link, remove, update } = v;
  const critical = useUi((u) => u.netCritical);
  const grouped = useUi((u) => u.netGroup);
  const selectedId = useUi((u) => u.selectedId);
  const inspectorOpen = useUi((u) => u.inspectorOpen);
  const [placed, setPlaced] = useState<Placed[] | null>(null);
  const [edgeId, setEdgeId] = useState<string | null>(null);
  const flow = useReactFlow();

  // Tasks shown: everything except Inbox tasks that have no links.
  // The sidebar's people filter.
  const hiddenPeople = useUi((u) => u.hiddenPeople);
  const hiddenTags = useUi((u) => u.hiddenTags);
  const byPeople = useMemo(() => shownBy(hiddenPeople, hiddenTags), [hiddenPeople, hiddenTags]);
  const shown = useMemo(() => {
    if (!s) return [];
    const linked = new Set(s.data.deps.flatMap((d) => [d.predId, d.succId]));
    // A routine is one box: its parts (and days) repeat, they aren't steps of the plan.
    const inRoutine = (t: { parentId: string | null }): boolean => {
      for (
        let p = t.parentId ? s.byId.get(t.parentId) : undefined;
        p;
        p = p.parentId ? s.byId.get(p.parentId) : undefined
      )
        if (p.repeat) return true;
      return false;
    };
    return s.ordered.filter(
      (r) =>
        !inRoutine(r.task) &&
        (r.summary || byPeople(r.task)) &&
        (r.task.repeat || !isUnscheduled(r.task) || linked.has(r.task.id) || r.summary),
    );
  }, [s, byPeople]);

  // Re-layout only when the structure changes, not when times move.
  const structure = useMemo(
    () =>
      JSON.stringify([
        grouped,
        shown.map((r) => [r.task.id, r.task.parentId, r.summary]),
        s?.data.deps.map((d) => [d.id, d.predId, d.succId]),
      ]),
    [shown, s, grouped],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `structure` captures what the layout depends on
  useEffect(() => {
    if (!s) return;
    let cancelled = false;
    const groups = new Set(grouped ? shown.filter((r) => r.summary).map((r) => r.task.id) : []);
    layoutNetwork(
      shown.map((r) => r.task),
      s.data.deps,
      groups,
    ).then((p) => {
      if (!cancelled) setPlaced(p);
    });
    return () => {
      cancelled = true;
    };
  }, [structure]);

  // Fit the drawing to the pane on first layout and whenever the pane resizes,
  // until the user pans or zooms.
  const pane = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const ready = useNodesInitialized();
  useEffect(() => {
    const el = pane.current;
    if (!placed || !ready || !el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const fit = () => {
      clearTimeout(t);
      t = setTimeout(() => !touched.current && flow.fitView({ padding: 0.12, maxZoom: 1 }), 30);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => {
      clearTimeout(t);
      ro.disconnect();
    };
  }, [placed, ready, flow]);

  const nodes = useMemo<(TaskNode | GroupNode)[]>(() => {
    if (!s || !placed) return [];
    const tz = s.data.project.timezone;
    const times = s.result?.times;
    return placed.map((p) => {
      const t = s.byId.get(p.id);
      const tt = times?.get(p.id);
      const crit = critical && !!tt?.critical;
      if (p.group) {
        const when = tt ? `${fmtWhen(tt.start, tz, s.projectStart)}–${fmtWhen(tt.end, tz, tt.start)}` : "";
        return {
          id: p.id,
          type: "frame",
          position: { x: p.x, y: p.y },
          width: p.w,
          height: p.h,
          parentId: p.parentId ?? undefined,
          selected: p.id === selectedId,
          draggable: false,
          data: { label: [s.wbs.get(p.id), t?.name.toUpperCase(), when].filter(Boolean).join(" · "), critical: crit },
        } satisfies GroupNode;
      }
      return {
        id: p.id,
        type: "task",
        position: { x: p.x, y: p.y },
        width: p.w,
        height: p.h,
        parentId: p.parentId ?? undefined,
        selected: p.id === selectedId,
        draggable: false,
        data: taskData(s, p.id, tt, peopleMap, crit, derived.violationIds.has(p.id)),
      } satisfies TaskNode;
    });
  }, [s, placed, critical, selectedId, peopleMap, derived]);

  // React Flow keeps measured sizes on its own copy of the nodes.
  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<TaskNode | GroupNode>([]);
  useEffect(() => setRfNodes(nodes), [nodes, setRfNodes]);

  const edges = useMemo<DepEdge[]>(() => {
    if (!s || !placed) return [];
    const on = new Set(placed.map((p) => p.id));
    const times = s.result?.times;
    return s.data.deps
      .filter((d) => on.has(d.predId) && on.has(d.succId))
      .map((d) => ({
        id: d.id,
        source: d.predId,
        target: d.succId,
        type: "dep",
        selected: d.id === edgeId,
        zIndex: 5,
        data: {
          dep: d,
          critical: critical && !!times?.get(d.predId)?.critical && !!times?.get(d.succId)?.critical,
          bad: derived.violatedDeps.has(d.id),
          v,
          names: `${s.byId.get(d.predId)?.name} → ${s.byId.get(d.succId)?.name}`,
          onSelect: () => setEdgeId(d.id),
        },
      }));
  }, [s, placed, critical, edgeId, derived, v]);

  // Delete removes the selected link; Escape clears.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, dialog, [contenteditable]")) return;
      const ui = useUi.getState();
      if ((e.key === "Delete" || e.key === "Backspace") && edgeId) {
        m.removeDep.mutate(edgeId);
        setEdgeId(null);
      } else if ((e.key === "Delete" || e.key === "Backspace") && ui.selectedId) remove(ui.selectedId);
      else if (e.key === "Escape") {
        setEdgeId(null);
        ui.select(null);
      } else if ((e.key === "n" || e.key === "N") && !e.metaKey && !e.ctrlKey) ui.set({ newTaskOpen: true });
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (isLoading) return <div className="p-6 text-muted">Loading…</div>;
  if (error || !s)
    return <div className="p-6 text-now">Could not load the project: {String((error as Error)?.message ?? "")}</div>;

  const finish = s.result?.finish;
  const nCritical = s.result ? [...s.result.times.values()].filter((t) => t.critical && !t.summary).length : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-3 py-2">
        <SidebarToggle />
        <Button variant="primary" onClick={() => useUi.getState().set({ newTaskOpen: true })} title="New task (N)">
          + Task
        </Button>
        <label className="flex items-center gap-1.5 text-muted">
          <input
            type="checkbox"
            checked={critical}
            onChange={(e) => useUi.getState().set({ netCritical: e.target.checked })}
          />
          Critical path
        </label>
        <label className="flex items-center gap-1.5 text-muted">
          <input
            type="checkbox"
            checked={grouped}
            onChange={(e) => useUi.getState().set({ netGroup: e.target.checked })}
          />
          Group by parent
        </label>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            touched.current = false;
            void flow.fitView({ padding: 0.12, maxZoom: 1, duration: 200 });
          }}
        >
          Fit
        </Button>
        <div className="flex-1" />
        {finish != null && (
          <span className="text-muted">
            finishes {fmtWhen(finish, s.data.project.timezone, s.projectStart)}
            {critical && nCritical > 0 && ` · ${nCritical} critical task(s)`}
          </span>
        )}
        <DetailsToggle />
      </div>

      {s.cycle && (
        <div role="alert" className="bg-warn-bg px-4 py-2 text-warn-fg">
          These tasks wait for each other in a loop, so they can't be scheduled:{" "}
          {s.cycle.map((id) => `${s.wbs.get(id)} ${s.byId.get(id)?.name}`).join(", ")}. Remove one of their links.
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div ref={pane} className="relative min-w-0 flex-1" data-testid="network">
          <ArrowDefs />
          {shown.length === 0 ? (
            <div className="flex h-full items-center justify-center text-muted">No tasks yet.</div>
          ) : !placed ? null : (
            <ReactFlow
              nodes={rfNodes}
              onNodesChange={onNodesChange}
              edges={edges}
              nodeTypes={NODE_TYPES}
              edgeTypes={EDGE_TYPES}
              nodesDraggable={false}
              nodesConnectable
              elementsSelectable
              deleteKeyCode={null}
              minZoom={0.2}
              zoomOnDoubleClick={false}
              maxZoom={2}
              onMoveStart={(ev) => {
                if (ev) touched.current = true;
              }}
              proOptions={{ hideAttribution: true }}
              isValidConnection={(c) => c.source !== c.target}
              onConnect={(c) => c.source && c.target && link(c.source, c.target)}
              onConnectEnd={(ev, st) => {
                // Dropped on a box rather than on its handle: link to that box.
                if (st.isValid || !st.fromNode) return;
                const pt = "changedTouches" in ev ? ev.changedTouches[0] : ev;
                if (!pt) return;
                const el = document
                  .elementsFromPoint(pt.clientX, pt.clientY)
                  .map((x) => x.closest<HTMLElement>(".react-flow__node"))
                  .find((x) => x && x.dataset.id !== st.fromNode?.id);
                const to = el?.dataset.id;
                if (to) link(st.fromNode.id, to);
              }}
              onNodeClick={(_, n) => {
                setEdgeId(null);
                useUi.getState().select(n.id);
              }}
              onNodeDoubleClick={(_, n) => useUi.getState().open(n.id)}
              onEdgeClick={(_, e) => setEdgeId(e.id)}
              onEdgeContextMenu={(ev, e) => {
                ev.preventDefault();
                setEdgeId(e.id);
              }}
              onPaneClick={() => {
                setEdgeId(null);
                useUi.getState().select(null);
              }}
            >
              <Background gap={16} color="var(--color-line)" />
            </ReactFlow>
          )}
        </div>
        {inspectorOpen && (
          <Inspector
            s={s}
            people={people}
            tags={tags}
            m={m}
            logs={logs}
            onLink={link}
            onDelete={remove}
            onUpdate={update}
            ensure={v.ensure}
          />
        )}
      </div>

      <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line bg-panel px-4 text-[11px] text-muted">
        <span>{s.data.deps.length} link(s)</span>
        {s.result && s.result.violations.length > 0 && (
          <span className="text-warn-fg">{s.result.violations.length} broken link(s)</span>
        )}
        <span className="ml-auto">
          Drag from a box's right edge to another box to link · click a link to edit it · Del removes
        </span>
      </footer>

      <NewTaskDialog s={s} people={people} tags={tags} m={m} />
      <Toast />
    </div>
  );
}

function taskData(
  s: Scheduled,
  id: string,
  tt: TaskTimes | undefined,
  people: Map<string, Person>,
  critical: boolean,
  bad: boolean,
): TaskData {
  const t = s.byId.get(id);
  const tz = s.data.project.timezone;
  const person = t?.assigneeId ? people.get(t.assigneeId) : undefined;
  const milestone = t?.kind === "milestone";
  const when = !tt
    ? ""
    : milestone
      ? fmtWhen(tt.start, tz, s.projectStart)
      : `${fmtWhen(tt.start, tz, s.projectStart)} → ${fmtWhen(tt.end, tz, tt.start)} · ${fmtDur(t?.durationMin ?? 0)}`;
  const status =
    t?.doneAt != null
      ? "done"
      : t && isUnscheduled(t)
        ? "not scheduled"
        : bad
          ? "starts too early"
          : critical
            ? "critical"
            : tt && tt.slack > 0
              ? `slack ${fmtDur(tt.slack)}`
              : t?.mode === "manual"
                ? "manual"
                : "";
  return {
    name: t?.name ?? "?",
    wbs: s.wbs.get(id) ?? "",
    when,
    who: person?.name ?? "",
    color: person?.color ?? GREY,
    status,
    critical,
    done: t?.doneAt != null,
    bad,
    milestone,
  };
}

// ---------- nodes ----------

const handle = "!h-3 !w-3 !border-2 !border-white !bg-accent opacity-0 group-hover:opacity-100";

function TaskBox({ data, selected }: NodeProps<TaskNode>) {
  return (
    <div data-task={data.name} className="group relative h-full w-full">
      <div
        className={cn(
          "flex h-full w-full flex-col overflow-hidden rounded-md border bg-panel text-left shadow-[0_1px_2px_rgba(0,0,0,.06)]",
          data.critical ? "border-2 border-now" : data.bad ? "border-now" : "border-line",
          selected && "outline-2 outline-offset-2 outline-ink",
          data.done && "opacity-60",
        )}
      >
        <div className="h-1 shrink-0" style={{ background: data.color }} />
        <div className="flex min-h-0 flex-1 flex-col justify-center gap-0.5 px-2.5">
          <div className="flex items-baseline gap-1.5 truncate text-[13px] font-semibold">
            {data.milestone && <span className="text-accent">◆</span>}
            <span className="text-muted tabular-nums">{data.wbs}</span>
            <span className={cn("truncate", data.done && "line-through")}>{data.name}</span>
          </div>
          <div className="truncate text-[11px] text-muted tabular-nums">{data.when}</div>
          <div className="flex gap-1.5 truncate text-[11px]">
            <span className="text-muted">{data.who}</span>
            {data.status && (
              <span className={cn(data.critical || data.bad ? "font-semibold text-now" : "text-muted")}>
                · {data.status}
              </span>
            )}
          </div>
        </div>
      </div>
      <Handle type="target" position={Position.Left} className={handle} />
      <Handle type="source" position={Position.Right} className={handle} title="Drag to another box to link" />
    </div>
  );
}

function GroupFrame({ data, selected }: NodeProps<GroupNode>) {
  return (
    <div
      className={cn(
        "group h-full w-full rounded-lg border-[1.5px] border-dashed bg-panel/40",
        data.critical ? "border-now/60" : "border-muted/50",
        selected && "border-ink",
      )}
    >
      <div className="px-3 pt-2 text-[11px] font-semibold tracking-wide text-muted">{data.label}</div>
      <Handle type="target" position={Position.Left} className={handle} />
      <Handle type="source" position={Position.Right} className={handle} />
    </div>
  );
}

const NODE_TYPES = { task: TaskBox, frame: GroupFrame };

// ---------- links ----------

const lagText = (lag: number) => (lag === 0 ? "" : `${lag > 0 ? "+" : "-"}${formatDuration(Math.abs(lag))}`);

function DepLink(p: EdgeProps<DepEdge>) {
  const [path, lx, ly] = getBezierPath(p);
  const d = p.data;
  if (!d) return null;
  const { dep, critical, bad, v } = d;
  const color = bad || critical ? "var(--color-now)" : p.selected ? "var(--color-ink)" : "var(--color-muted)";
  const label = `${dep.type}${dep.lagMin ? ` ${lagText(dep.lagMin)}` : ""}`;
  return (
    <>
      <BaseEdge
        id={p.id}
        path={path}
        markerEnd={`url(#kedo-arrow-${bad || critical ? "red" : "grey"})`}
        interactionWidth={14}
        style={{
          stroke: color,
          strokeWidth: critical || p.selected ? 2.5 : 1.5,
          strokeDasharray: bad || dep.type !== "FS" ? "5 4" : undefined,
        }}
      />
      <EdgeLabelRenderer>
        <div
          className="nodrag nopan pointer-events-auto absolute"
          style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)`, zIndex: 6 }}
        >
          {p.selected ? (
            <DepEditor dep={dep} v={v} />
          ) : (
            <button
              type="button"
              data-link={`${dep.predId}>${dep.succId}`}
              aria-label={`Edit link ${d.names}`}
              onClick={d.onSelect}
              className={cn(
                "rounded border bg-panel px-1 text-[10px] font-semibold hover:border-ink",
                bad || critical ? "border-now/50 text-now" : "border-line text-muted",
              )}
            >
              {label}
            </button>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

function DepEditor({ dep, v }: { dep: Dependency; v: ProjectView }) {
  return (
    <fieldset
      aria-label="Edit link"
      className="flex items-center gap-1 rounded-md border border-ink bg-panel p-1 text-xs shadow-md"
    >
      <select
        aria-label="Link type"
        value={dep.type}
        onChange={(e) => v.m.updateDep.mutate({ id: dep.id, patch: { type: e.target.value as DepType } })}
        className="rounded border border-line bg-panel"
      >
        {DEP_TYPES.map((t) => (
          <option key={t}>{t}</option>
        ))}
      </select>
      <input
        aria-label="Lag"
        key={dep.lagMin}
        defaultValue={lagText(dep.lagMin)}
        placeholder="+0m"
        onBlur={(e) => {
          const s = e.target.value.trim();
          const neg = s.startsWith("-");
          const min = s === "" ? 0 : parseDuration(s.replace(/^[+-]/, ""));
          if (min != null && (neg ? -min : min) !== dep.lagMin)
            v.m.updateDep.mutate({ id: dep.id, patch: { lagMin: neg ? -min : min } });
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        className="w-14 rounded border border-line px-1"
      />
      <button
        type="button"
        aria-label="Remove link"
        className="px-1 text-muted hover:text-now"
        onClick={() => v.m.removeDep.mutate(dep.id)}
      >
        ✕
      </button>
    </fieldset>
  );
}

const EDGE_TYPES = { dep: DepLink };

/** Arrow heads shared by all links. */
function ArrowDefs() {
  return (
    <svg width="0" height="0" className="absolute" aria-hidden="true">
      <defs>
        {[
          ["grey", "var(--color-muted)"],
          ["red", "var(--color-now)"],
        ].map(([k, c]) => (
          <marker
            key={k}
            id={`kedo-arrow-${k}`}
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="9"
            markerHeight="9"
            markerUnits="userSpaceOnUse"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L10,5 L0,10 z" fill={c} />
          </marker>
        ))}
      </defs>
    </svg>
  );
}
