// The project in the top bar: its name as a button (a folder, the name, ▾),
// the same with the sidebar shown or hidden. Its menu: the projects to switch
// to, Rename…, Import / Export… (the project's plan as YAML, JSON, CSV or a
// calendar), New project…, Delete project…. Rename turns the button into the
// name's field. The three menus, left to right: the kedo menu (the app), the
// open tab's ▾ (the workspace: TabStrip.tsx), this one (the project).
import { useNavigate } from "@tanstack/react-router";
import { Check, ChevronDown, FolderOpen } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { useDismiss } from "@/components/ui/WorkspaceMenu";
import { useRoom } from "@/lib/addons";
import { promptBox } from "@/lib/ask";
import { useCreateProject, useProjects, useRenameProject } from "@/lib/kedo";
import { toast } from "@/lib/store";
import { cn } from "@/lib/utils";
import { useDeleteProjectAsked } from "./projectDelete";

export function ProjectButton({
  id,
  name,
  view,
  onImportExport,
}: {
  id: string;
  name: string;
  view?: string;
  onImportExport: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, box);
  const { data: projects } = useProjects();
  const navigate = useNavigate();
  const rename = useRenameProject();
  const create = useCreateProject();
  const room = useRoom();
  const remove = useDeleteProjectAsked(id, view);
  const go = (to: string) =>
    void navigate({ to: "/p/$projectId/$view", params: { projectId: to, view: view ?? "gantt" } });
  const run = (f: () => unknown) => () => {
    setOpen(false);
    void Promise.resolve()
      .then(f)
      .catch((e) => toast(e instanceof Error ? e.message : String(e)));
  };

  if (editing)
    return (
      <Input
        autoFocus
        aria-label="Project name"
        defaultValue={name}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") setEditing(false);
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const v = e.currentTarget.value.trim();
          if (v && v !== name) rename.mutate({ id, name: v });
          setEditing(false);
        }}
        className="h-8 w-56 shrink-0 text-sm font-semibold"
      />
    );

  const item = "rounded-md px-2 py-1.5 text-left hover:bg-ground";
  return (
    <div ref={box} className="relative max-w-[260px] min-w-24 shrink">
      <button
        type="button"
        aria-label={`Project: ${name}`}
        aria-expanded={open}
        title={`Project: ${name} (switch, rename, import / export…)`}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-md border border-line bg-panel px-2 text-sm font-semibold hover:bg-ground",
          open && "bg-ground",
        )}
      >
        <FolderOpen size={15} aria-hidden className="shrink-0 text-muted" />
        <span className="min-w-0 truncate">{name}</span>
        <ChevronDown size={12} aria-hidden className="shrink-0 text-muted" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Project"
          className="absolute top-9 left-0 z-50 flex max-h-[70vh] w-64 flex-col gap-0.5 overflow-y-auto rounded-lg border border-line bg-panel p-2 text-[13px] shadow-lg"
        >
          <div className="px-2 pt-1 pb-0.5 text-[11px] font-semibold tracking-wide text-muted uppercase">Projects</div>
          {projects?.map((p) => (
            <button
              key={p.id}
              type="button"
              role="menuitemradio"
              aria-checked={p.id === id}
              onClick={run(() => p.id !== id && go(p.id))}
              className={cn(item, "flex items-center gap-2")}
            >
              <span className="w-3.5 shrink-0 text-accent">{p.id === id && <Check size={13} aria-hidden />}</span>
              <span className={cn("min-w-0 truncate", p.id === id && "font-semibold")}>{p.name}</span>
            </button>
          ))}
          <div className="my-1 h-px bg-line" />
          <button type="button" role="menuitem" className={item} onClick={run(() => setEditing(true))}>
            Rename…
          </button>
          <button
            type="button"
            role="menuitem"
            title="This project's plan as YAML, JSON, CSV or a calendar (ICS)"
            className={item}
            onClick={run(onImportExport)}
          >
            Import / Export…
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={run(async () => {
              // When there's no room for another (an add-on's limit), it says so before a name is typed.
              if (!room({ projects: 1 })) return;
              const n = await promptBox("Name of the new project", "", { ok: "Create" });
              if (!n) return;
              const p = await create.mutateAsync(n);
              go(p.id);
            })}
          >
            New project…
          </button>
          <button type="button" role="menuitem" className={cn(item, "text-now")} onClick={run(() => remove(id, name))}>
            Delete project…
          </button>
        </div>
      )}
    </div>
  );
}
