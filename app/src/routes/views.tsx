import { Navigate, useParams } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { CalendarView } from "@/components/calendar/CalendarView";
import { GanttView } from "@/components/gantt/GanttView";
import { ReportsView } from "@/components/reports/ReportsView";
import { Button } from "@/components/ui/button";
import { useCreateProject, useProjects } from "@/lib/kedo";
import { toast } from "@/lib/store";
import { VIEWS } from "./shell";

// The Network view brings React Flow and ELK (~1.5 MB); load it on first use.
const NetworkView = lazy(() => import("@/components/network/NetworkView").then((m) => ({ default: m.NetworkView })));

const MILESTONE: Record<string, string> = {
  gantt: "M2 — task grid, Gantt and inspector",
  calendar: "M3 — day / week / month, inbox, timer",
  network: "M5 — network diagram",
  reports: "M4 — tag × person reports",
};

export function HomePage() {
  const { data: projects, isLoading } = useProjects();
  const create = useCreateProject();
  if (isLoading) return null;
  const first = projects?.[0];
  if (first) return <Navigate to="/p/$projectId/$view" params={{ projectId: first.id, view: "gantt" }} />;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 text-muted">
      <div className="text-base font-semibold text-ink">No projects yet</div>
      <div>Create one to start planning.</div>
      <Button
        variant="primary"
        onClick={() =>
          create.mutate("My first project", { onError: (e) => toast(e instanceof Error ? e.message : String(e)) })
        }
      >
        + New project
      </Button>
    </div>
  );
}

export function ProjectViewPage() {
  const { view, projectId } = useParams({ from: "/_app/p/$projectId/$view" });
  const known = VIEWS.find((v) => v.id === view);
  if (view === "gantt") return <GanttView key={projectId} projectId={projectId} />;
  if (view === "calendar") return <CalendarView key={projectId} projectId={projectId} />;
  if (view === "network")
    return (
      <Suspense fallback={<div className="p-6 text-muted">Loading…</div>}>
        <NetworkView key={projectId} projectId={projectId} />
      </Suspense>
    );
  if (view === "reports") return <ReportsView key={projectId} projectId={projectId} />;
  if (!known) return <div className="p-6 text-muted">Unknown view “{view}”.</div>;
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="flex max-w-md flex-col gap-2 rounded-xl border border-dashed border-line bg-panel p-6 text-center">
        <div className="text-base font-semibold">{known.label}</div>
        <div className="text-muted">Coming in {MILESTONE[view]}.</div>
      </div>
    </div>
  );
}
