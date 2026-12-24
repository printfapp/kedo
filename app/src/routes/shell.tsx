import { isUnscheduled, type Person, type Tag } from "@kedo/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { Keyboard, PanelLeftClose } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { EntryDialog } from "@/components/calendar/Track";
import { IoDialog } from "@/components/io/IoDialog";
import { PinnedTrackers, TimerBar, TrackBox } from "@/components/trackers/QuickTrack";
import { AmountDialog } from "@/components/ui/AmountDialog";
import { Button } from "@/components/ui/button";
import { ChoiceDialog } from "@/components/ui/ChoiceDialog";
import { Input } from "@/components/ui/input";
import { ScopeDialog } from "@/components/ui/ScopeDialog";
import { SettingsDialog } from "@/components/ui/SettingsDialog";
import { ShortcutsDialog, useShortcuts } from "@/components/ui/ShortcutsDialog";
import { TaskMenu } from "@/components/ui/TaskMenu";
import { WorkspaceMenu } from "@/components/ui/WorkspaceMenu";
import { addons, useRoom, useUser } from "@/lib/addons";
import { confirmBox } from "@/lib/ask";
import { desktop } from "@/lib/desktop";
import { useTrackers } from "@/lib/entries";
import { kedo, qk, useCreateProject, useDeleteProject, usePeople, useProjects, useRenameProject } from "@/lib/kedo";
import { PALETTE, personColor } from "@/lib/ops";
import { projectKey, useTags } from "@/lib/project";
import { toast, useUi } from "@/lib/store";
import { cn } from "@/lib/utils";

export const VIEWS = [
  { id: "gantt", label: "Gantt" },
  { id: "calendar", label: "Calendar" },
  { id: "network", label: "Network" },
  { id: "reports", label: "Reports" },
] as const;
export type ViewId = (typeof VIEWS)[number]["id"];

export function Shell() {
  const params = useParams({ strict: false }) as { projectId?: string; view?: string };
  const { data: projects } = useProjects();
  const current = projects?.find((p) => p.id === params.projectId);
  const sidebarOpen = useUi((u) => u.sidebarOpen);
  const me = usePeople().data?.find((p) => p.isSelf)?.id ?? null;
  const Banner = addons.Banner;
  // "[" shows or hides the left pane, as in Linear and Notion-like apps.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (
        e.key !== "[" ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        el.closest("input, textarea, select, [contenteditable]")
      )
        return;
      e.preventDefault();
      useUi.getState().set({ sidebarOpen: !useUi.getState().sidebarOpen });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-full flex-col">
      <Header projectName={current?.name} projectId={current?.id} view={params.view} me={me} />
      <TimerBar me={me} />
      <div className="flex min-h-0 flex-1">
        {sidebarOpen && <Sidebar activeId={current?.id} view={params.view} />}
        <main className="flex min-w-0 flex-1 flex-col">
          {Banner && <Banner />}
          <Outlet />
        </main>
        <ScopeDialog />
        <AmountDialog />
        <ChoiceDialog />
        <SettingsDialog />
        <ShortcutsDialog />
        <TrackBox me={me} />
        <EntryDialog me={me} />
        <TaskMenu />
      </div>
    </div>
  );
}

function Header({
  projectName,
  projectId,
  view,
  me,
}: {
  projectName?: string;
  projectId?: string;
  view?: string;
  me: string | null;
}) {
  const user = useUser();
  const navigate = useNavigate();
  const initials = (user?.name || user?.email || "?").slice(0, 2);
  const [io, setIo] = useState(false);
  const sidebarOpen = useUi((u) => u.sidebarOpen);
  const { data: projects } = useProjects();

  return (
    // A narrow window (under 1024px): tighter, and the shortcuts button goes (? opens them).
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-4 lg:gap-4">
      <div className="flex shrink-0 items-center gap-1.5 text-base font-bold tracking-tight">
        <img src="/favicon.svg" alt="kedo" className="h-6 w-6" />
        {/* A narrow window: the logo alone, the room to the names. */}
        <span className="hidden lg:inline" aria-hidden>
          kedo
        </span>
        {__KEDO_CHANNEL__ !== "production" && (
          <span
            title={`A ${__KEDO_CHANNEL__} build: its own settings, sign-ins and data`}
            className="rounded bg-warn-bg px-1.5 py-px text-[10px] font-semibold tracking-wide text-warn-fg uppercase"
          >
            {__KEDO_CHANNEL__}
          </span>
        )}
      </div>
      {(desktop || addons.workspaceMenu) && <WorkspaceMenu />}
      {projectName && projectId && sidebarOpen && <ProjectTitle id={projectId} name={projectName} />}
      {projectId && !sidebarOpen && (
        // With the sidebar hidden, the title switches projects.
        <select
          aria-label="Project"
          value={projectId}
          onChange={(e) =>
            void navigate({ to: "/p/$projectId/$view", params: { projectId: e.target.value, view: view ?? "gantt" } })
          }
          className="max-w-[220px] min-w-20 truncate rounded-md border border-transparent bg-transparent py-1 pr-1 text-sm font-semibold hover:border-line"
        >
          {projects?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
      {projectId && (
        <nav aria-label="Views" className="flex gap-0.5 rounded-lg bg-chip p-[3px]">
          {VIEWS.map((v) => (
            <Link
              key={v.id}
              to="/p/$projectId/$view"
              params={{ projectId, view: v.id }}
              className={cn(
                "rounded-md px-3 py-1 text-muted",
                view === v.id && "bg-panel font-semibold text-ink shadow-[0_1px_2px_rgba(0,0,0,.08)]",
              )}
            >
              {v.label}
            </Link>
          ))}
        </nav>
      )}
      <div className="flex-1" />
      <PinnedTrackers me={me} />
      {projectId && (
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0"
          onClick={() => setIo(true)}
          title="YAML, JSON, CSV and calendar (ICS)"
        >
          Import / Export
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="hidden lg:inline-flex"
        onClick={() => useShortcuts.getState().set(true)}
        title="Keyboard shortcuts (?)"
        aria-label="Keyboard shortcuts"
      >
        <Keyboard size={16} aria-hidden />
      </Button>
      {io && projectId && <IoDialog projectId={projectId} onClose={() => setIo(false)} />}
      <AccountMenu name={user?.name ?? ""} email={user?.email ?? ""} initials={initials} />
    </header>
  );
}

/** A project's name; click (or double-click in the sidebar) to rename it. */
function ProjectTitle({ id, name, className }: { id: string; name: string; className?: string }) {
  const [editing, setEditing] = useState(false);
  const rename = useRenameProject();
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
        className="h-7 w-56 text-sm font-semibold"
      />
    );
  return (
    <button
      type="button"
      title="Rename the project"
      onClick={() => setEditing(true)}
      className={cn("max-w-[260px] min-w-20 truncate rounded px-1 text-sm font-semibold hover:bg-ground", className)}
    >
      {name}
    </button>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <div className="px-2 pb-1.5 text-[11px] font-semibold tracking-wider text-muted uppercase">{children}</div>;
}

function Sidebar({ activeId, view }: { activeId?: string; view?: string }) {
  const { data: projects, isLoading } = useProjects();
  const { data: people } = usePeople();
  const { data: tags } = useTags();
  const create = useCreateProject();
  const room = useRoom();
  const SidebarEnd = addons.SidebarEnd;
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const rename = useRenameProject();
  const hiddenPeople = useUi((u) => u.hiddenPeople);
  const hiddenTags = useUi((u) => u.hiddenTags);
  const removeProject = useDeleteProject();
  const [menu, setMenu] = useState<{ id: string; name: string; x: number; y: number } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    let p: Awaited<ReturnType<typeof create.mutateAsync>>;
    try {
      p = await create.mutateAsync(name.trim());
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
      return;
    }
    setName("");
    setAdding(false);
    await navigate({ to: "/p/$projectId/$view", params: { projectId: p.id, view: "gantt" } });
  }

  return (
    <aside className="flex w-[210px] shrink-0 flex-col gap-5 overflow-y-auto border-r border-line bg-panel px-2.5 py-3.5">
      <section className="flex flex-col gap-0.5">
        <div className="flex items-center justify-between">
          <SectionTitle>Projects</SectionTitle>
          {/* Shown again from the button before + Task (or the [ key). */}
          <button
            type="button"
            title="Hide this pane ([)"
            aria-label="Hide this pane"
            onClick={() => useUi.getState().set({ sidebarOpen: false })}
            className="-mt-1.5 mr-0.5 flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-ground hover:text-ink"
          >
            <PanelLeftClose size={14} aria-hidden /> Hide
          </button>
        </div>
        {isLoading && <div className="px-2 text-muted">Loading…</div>}
        {projects?.map((p) =>
          renaming === p.id ? (
            <div key={p.id} className="px-1">
              <Input
                autoFocus
                aria-label="Project name"
                defaultValue={p.name}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape") setRenaming(null);
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                onBlur={(e) => {
                  const v = e.currentTarget.value.trim();
                  if (v && v !== p.name) rename.mutate({ id: p.id, name: v });
                  setRenaming(null);
                }}
              />
            </div>
          ) : (
            <div key={p.id} className="group/proj relative flex items-center">
              <Link
                to="/p/$projectId/$view"
                params={{ projectId: p.id, view: view ?? "gantt" }}
                title="Double-click to rename · right-click for more"
                onDoubleClick={() => setRenaming(p.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ id: p.id, name: p.name, x: e.clientX, y: e.clientY });
                }}
                className={cn(
                  "min-w-0 flex-1 truncate rounded-md py-1.5 pr-7 pl-2 hover:bg-ground",
                  p.id === activeId && "bg-accent-soft font-semibold hover:bg-accent-soft",
                )}
              >
                {p.name}
              </Link>
              <button
                type="button"
                aria-label={`More for ${p.name}`}
                title="Rename, delete…"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({ id: p.id, name: p.name, x: r.left, y: r.bottom + 4 });
                }}
                className="absolute right-1 rounded px-1 text-muted opacity-0 group-hover/proj:opacity-100 hover:bg-chip hover:text-ink focus:opacity-100"
              >
                ⋯
              </button>
            </div>
          ),
        )}
        {menu && (
          <ProjectMenu
            at={menu}
            onClose={() => setMenu(null)}
            onRename={() => setRenaming(menu.id)}
            onDelete={async () => {
              if (
                !(await confirmBox(
                  `Delete the project “${menu.name}” with all its tasks, links and logged time? This can't be undone.`,
                  { ok: "Delete", danger: true },
                ))
              )
                return;
              await removeProject.mutateAsync(menu.id);
              if (menu.id === activeId) {
                const next = projects?.find((x) => x.id !== menu.id);
                await navigate(
                  next
                    ? { to: "/p/$projectId/$view", params: { projectId: next.id, view: view ?? "gantt" } }
                    : { to: "/" },
                );
              }
            }}
          />
        )}
        {adding ? (
          <form onSubmit={submit} className="px-1 pt-1">
            <Input
              autoFocus
              aria-label="New project name"
              placeholder="Project name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setAdding(false)}
              onBlur={() => !name && setAdding(false)}
            />
          </form>
        ) : (
          <button
            type="button"
            className="rounded-md px-2 py-1.5 text-left text-muted hover:bg-ground hover:text-ink"
            onClick={() => {
              // When there's no room for another (an add-on's limit), it says so before a name is typed.
              if (room({ projects: 1 })) setAdding(true);
            }}
          >
            + New project
          </button>
        )}
      </section>

      <section className="flex flex-col gap-0.5">
        <SectionTitle>Inbox</SectionTitle>
        {activeId ? <InboxLink projectId={activeId} /> : <div className="px-2 py-1.5 text-muted">Unscheduled</div>}
      </section>

      <section className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <SectionTitle>People</SectionTitle>
          {hiddenPeople.length > 0 && (
            <button
              type="button"
              onClick={() => useUi.getState().set({ hiddenPeople: [] })}
              className="-mt-1.5 mr-0.5 rounded px-1.5 py-0.5 text-[11px] text-accent hover:bg-ground"
            >
              Show all
            </button>
          )}
        </div>
        {people?.map((p) => (
          <PersonRow key={p.id} person={p} all={people.map((x) => x.id)} />
        ))}
        <label className="flex items-center gap-2 px-2 py-1 text-muted">
          <input
            type="checkbox"
            aria-label="Show tasks for nobody"
            checked={!hiddenPeople.includes("")}
            onChange={() => togglePerson("")}
          />
          <span className="h-3.5 w-3.5 shrink-0 rounded-[3px] border border-dashed border-muted" />
          Nobody
        </label>
        <AddPerson count={people?.length ?? 0} names={people?.map((p) => p.name.toLowerCase()) ?? []} />
      </section>

      <section className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <SectionTitle>Tags</SectionTitle>
          {hiddenTags.length > 0 && (
            <button
              type="button"
              onClick={() => useUi.getState().set({ hiddenTags: [] })}
              className="-mt-1.5 mr-0.5 rounded px-1.5 py-0.5 text-[11px] text-accent hover:bg-ground"
            >
              Show all
            </button>
          )}
        </div>
        {tags?.length ? (
          <>
            {tags.map((t) => (
              <TagRow key={t.id} tag={t} tags={tags} />
            ))}
            <label className="flex items-center gap-2 px-2 py-1 text-muted">
              <input
                type="checkbox"
                aria-label="Show tasks with no tag"
                checked={!hiddenTags.includes("")}
                onChange={() => toggleTag("")}
              />
              <span className="h-3 w-3 shrink-0 rounded-full border border-dashed border-muted" />
              No tag
            </label>
          </>
        ) : (
          <div className="px-2 text-muted">No tags yet</div>
        )}
      </section>

      <TrackersSection />

      {SidebarEnd && <SidebarEnd />}
    </aside>
  );
}

/** Unscheduled tasks of the open project; opens the Calendar, where they can be dragged in. */
function InboxLink({ projectId }: { projectId: string }) {
  const { data } = useQuery({ queryKey: projectKey(projectId), queryFn: () => kedo.loadProject(projectId) });
  const n = data?.tasks.filter(
    (t) => isUnscheduled(t) && !t.anytime && t.doneAt == null && !data.tasks.some((c) => c.parentId === t.id),
  ).length;
  return (
    <Link
      to="/p/$projectId/$view"
      params={{ projectId, view: "calendar" }}
      className="flex justify-between rounded-md px-2 py-1.5 hover:bg-ground"
    >
      <span>Unscheduled</span>
      <span className="text-muted">{n ?? ""}</span>
    </Link>
  );
}

/** "available" / "ready" while the desktop app has an update; null otherwise (and on the web). */
/** An add-on's dot on the avatar (an update), else none. */
const noBadge = () => null;
function useUpdateBadge() {
  return (addons.useBadge ?? noBadge)();
}

/** The avatar: Settings, and what an add-on adds (who is signed in, Sign out). */
function AccountMenu(p: { name: string; email: string; initials: string }) {
  const Extra = addons.AccountMenu;
  const [open, setOpen] = useState(false);
  const update = useUpdateBadge();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", outside);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={p.email ? `Signed in as ${p.name || p.email}` : "Me and Settings"}
        aria-expanded={open}
        title={p.email}
        onClick={() => setOpen(!open)}
        className="relative flex h-7 w-7 items-center justify-center rounded-full bg-[#3b6fd8] text-xs font-semibold text-white hover:ring-2 hover:ring-accent/30"
      >
        {p.initials}
        {/* Desktop app: a dot when an update is there or installed. */}
        {update && (
          <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-now">
            <span className="sr-only">{update === "ready" ? "Update installed: restart" : "Update available"}</span>
          </span>
        )}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Account"
          className="absolute top-9 right-0 z-50 flex w-64 flex-col gap-2 rounded-md border border-line bg-panel p-3 text-[13px] shadow-lg"
        >
          {Extra && <Extra close={() => setOpen(false)} />}
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => {
              setOpen(false);
              useUi.getState().set({ settingsOpen: true });
            }}
          >
            Settings…
            {update && (
              <span className="h-2 w-2 rounded-full bg-now">
                <span className="sr-only">Update available</span>
              </span>
            )}
          </Button>
        </div>
      )}
    </div>
  );
}

/** A project's menu in the sidebar (⋯ or right-click): rename, delete. */
function ProjectMenu(p: {
  at: { x: number; y: number };
  onClose: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const { onClose } = p;
  useEffect(() => {
    const outside = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", outside);
    window.addEventListener("keydown", esc);
    box.current?.querySelector("button")?.focus();
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("keydown", esc);
    };
  }, [onClose]);
  const item = "w-full rounded px-2 py-1.5 text-left hover:bg-ground focus:bg-ground focus:outline-none";
  return (
    <div
      ref={box}
      role="menu"
      aria-label="Project menu"
      style={{ left: p.at.x, top: p.at.y }}
      className="fixed z-50 flex w-44 flex-col rounded-md border border-line bg-panel p-1 text-[13px] shadow-lg"
    >
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={() => {
          onClose();
          p.onRename();
        }}
      >
        Rename
      </button>
      <button
        type="button"
        role="menuitem"
        className={cn(item, "text-now")}
        onClick={() => {
          onClose();
          p.onDelete();
        }}
      >
        Delete project…
      </button>
    </div>
  );
}

/** A person in the sidebar: the swatch changes their colour, double-click the name renames them. */
/** The tag filter: switch a tag's tasks off or on in every view ("" = No tag). */
function toggleTag(id: string) {
  const h = useUi.getState().hiddenTags;
  useUi.getState().set({ hiddenTags: h.includes(id) ? h.filter((x) => x !== id) : [...h, id] });
}

/**
 * A tag in the sidebar: the checkbox filters, the swatch
 * changes its colour, double-click renames; ⋯: Rename, Merge into…, Delete…
 * Tags belong to the account (all projects); later, to the workspace.
 */
function TagRow({ tag, tags }: { tag: Tag; tags: Tag[] }) {
  const qc = useQueryClient();
  const hidden = useUi((u) => u.hiddenTags.includes(tag.id));
  const [panel, setPanel] = useState<null | "colour" | "menu" | "merge">(null);
  const [renaming, setRenaming] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!panel) return;
    const outside = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setPanel(null);
    window.addEventListener("mousedown", outside);
    return () => window.removeEventListener("mousedown", outside);
  }, [panel]);
  // Tasks' tags change too (delete, merge): refresh everything.
  const done = () => qc.invalidateQueries();
  const save = async (patch: { name?: string; color?: string }) => {
    await kedo.updateTag(tag.id, patch);
    await done();
  };
  const color = tag.color || "#9aa1ab";
  const item = "w-full rounded px-2 py-1.5 text-left hover:bg-ground focus:bg-ground focus:outline-none";
  return (
    <div ref={box} className="group/tag relative flex items-center gap-2 px-2 py-1">
      <input
        type="checkbox"
        aria-label={`Show #${tag.name} tasks`}
        title="Show or hide this tag's tasks in every view"
        checked={!hidden}
        onChange={() => toggleTag(tag.id)}
      />
      <button
        type="button"
        aria-label={`Colour of #${tag.name}`}
        title="Change colour"
        onClick={() => setPanel(panel === "colour" ? null : "colour")}
        className="h-3 w-3 shrink-0 rounded-full ring-offset-1 hover:ring-2 hover:ring-line"
        style={{ background: color }}
      />
      {renaming ? (
        <Input
          autoFocus
          aria-label="Tag name"
          defaultValue={tag.name}
          className="h-7"
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") setRenaming(false);
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const v = e.currentTarget.value.trim().replace(/^#/, "");
            setRenaming(false);
            if (!v || v === tag.name) return;
            if (tags.some((t) => t.id !== tag.id && t.name.toLowerCase() === v.toLowerCase()))
              return toast(`#${v} exists already: use Merge into… to combine them.`);
            void save({ name: v });
          }}
        />
      ) : (
        <button
          type="button"
          className="truncate text-left"
          title="Double-click to rename"
          onDoubleClick={() => setRenaming(true)}
        >
          #{tag.name}
        </button>
      )}
      <span className="ml-auto flex items-center opacity-0 group-hover/tag:opacity-100 focus-within:opacity-100">
        <button
          type="button"
          title="Show only this tag's tasks"
          aria-label={`Only #${tag.name}`}
          onClick={() =>
            useUi.getState().set({ hiddenTags: [...tags.map((t) => t.id).filter((x) => x !== tag.id), ""] })
          }
          className="rounded px-1 text-[11px] text-muted hover:bg-chip hover:text-ink"
        >
          only
        </button>
        <button
          type="button"
          aria-label={`More for #${tag.name}`}
          title="Rename, merge, delete…"
          onClick={() => setPanel(panel === "menu" ? null : "menu")}
          className="rounded px-1 text-muted hover:bg-chip hover:text-ink"
        >
          ⋯
        </button>
      </span>
      {panel === "colour" && (
        <div
          role="dialog"
          aria-label={`Colour for #${tag.name}`}
          className="absolute top-7 left-6 z-50 flex w-[150px] flex-wrap gap-1.5 rounded-md border border-line bg-panel p-2 shadow-lg"
        >
          {PALETTE.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              aria-pressed={c.toLowerCase() === color.toLowerCase()}
              onClick={() => {
                void save({ color: c });
                setPanel(null);
              }}
              className={cn(
                "h-6 w-6 rounded-full",
                c.toLowerCase() === color.toLowerCase() && "ring-2 ring-ink ring-offset-1",
              )}
              style={{ background: c }}
            />
          ))}
        </div>
      )}
      {panel === "menu" && (
        <div
          role="menu"
          aria-label={`#${tag.name} menu`}
          className="absolute top-7 right-1 z-50 flex w-40 flex-col rounded-md border border-line bg-panel p-1 text-[13px] shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={() => {
              setPanel(null);
              setRenaming(true);
            }}
          >
            Rename
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            disabled={tags.length < 2}
            onClick={() => setPanel("merge")}
          >
            Merge into…
          </button>
          <button
            type="button"
            role="menuitem"
            className={cn(item, "text-now")}
            onClick={async () => {
              setPanel(null);
              if (
                !(await confirmBox(`Delete #${tag.name}? It's taken off every task, in all projects.`, {
                  ok: "Delete",
                  danger: true,
                }))
              )
                return;
              await kedo.deleteTag(tag.id);
              useUi.getState().set({ hiddenTags: useUi.getState().hiddenTags.filter((x) => x !== tag.id) });
              await done();
            }}
          >
            Delete…
          </button>
        </div>
      )}
      {panel === "merge" && (
        <div
          role="menu"
          aria-label={`Merge #${tag.name} into`}
          className="absolute top-7 right-1 z-50 flex max-h-60 w-44 flex-col overflow-y-auto rounded-md border border-line bg-panel p-1 text-[13px] shadow-lg"
        >
          <div className="px-2 py-1 text-[11px] text-muted">Merge #{tag.name} into:</div>
          {tags
            .filter((t) => t.id !== tag.id)
            .map((t) => (
              <button
                key={t.id}
                type="button"
                role="menuitem"
                className={item}
                onClick={async () => {
                  setPanel(null);
                  if (
                    !(await confirmBox(
                      `Merge #${tag.name} into #${t.name}? Its tasks get #${t.name}; #${tag.name} is deleted.`,
                      { ok: "Merge" },
                    ))
                  )
                    return;
                  await kedo.mergeTag(tag.id, t.id);
                  await done();
                }}
              >
                #{t.name}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

/** The people filter: switch someone's tasks off or on in every view ("" = Nobody). */
function togglePerson(id: string) {
  const h = useUi.getState().hiddenPeople;
  useUi.getState().set({ hiddenPeople: h.includes(id) ? h.filter((x) => x !== id) : [...h, id] });
}

function PersonRow({ person, all }: { person: Person; all: string[] }) {
  const qc = useQueryClient();
  const hidden = useUi((u) => u.hiddenPeople.includes(person.id));
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", outside);
    return () => window.removeEventListener("mousedown", outside);
  }, [open]);
  const save = async (patch: { name?: string; color?: string }) => {
    await kedo.updatePerson(person.id, patch);
    await qc.invalidateQueries({ queryKey: qk.people });
  };
  return (
    <div ref={box} className="group/person relative flex items-center gap-2 px-2 py-1">
      <input
        type="checkbox"
        aria-label={`Show ${person.name}'s tasks`}
        title="Show or hide this person's tasks in every view"
        checked={!hidden}
        onChange={() => togglePerson(person.id)}
      />
      <button
        type="button"
        aria-label={`Colour of ${person.name}`}
        title="Change colour"
        onClick={() => setOpen(!open)}
        className="h-3.5 w-3.5 shrink-0 rounded-[3px] ring-offset-1 hover:ring-2 hover:ring-line"
        style={{ background: person.color }}
      />
      {renaming ? (
        <Input
          autoFocus
          aria-label="Person's name"
          defaultValue={person.name}
          className="h-7"
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") setRenaming(false);
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const v = e.currentTarget.value.trim();
            if (v && v !== person.name) void save({ name: v });
            setRenaming(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="truncate text-left"
          title="Double-click to rename"
          onDoubleClick={() => setRenaming(true)}
        >
          {person.name}
        </button>
      )}
      <button
        type="button"
        title="Show only this person's tasks"
        aria-label={`Only ${person.name}`}
        onClick={() => useUi.getState().set({ hiddenPeople: [...all.filter((x) => x !== person.id), ""] })}
        className="ml-auto rounded px-1 text-[11px] text-muted opacity-0 group-hover/person:opacity-100 hover:bg-chip hover:text-ink focus:opacity-100"
      >
        only
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={`Colour for ${person.name}`}
          className="absolute top-7 left-6 z-50 flex w-[150px] flex-wrap gap-1.5 rounded-md border border-line bg-panel p-2 shadow-lg"
        >
          {PALETTE.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              aria-pressed={c.toLowerCase() === person.color.toLowerCase()}
              onClick={() => {
                void save({ color: c });
                setOpen(false);
              }}
              className={cn(
                "h-6 w-6 rounded",
                c.toLowerCase() === person.color.toLowerCase() && "ring-2 ring-ink ring-offset-1",
              )}
              style={{ background: c }}
            />
          ))}
          <label className="flex w-full items-center gap-1.5 pt-1 text-xs text-muted">
            <input
              type="color"
              aria-label="Any colour"
              value={person.color}
              onChange={(e) => {
                // The picker fires while dragging: save once it settles.
                const c = e.target.value;
                if (timer.current) clearTimeout(timer.current);
                timer.current = setTimeout(() => void save({ color: c }), 300);
              }}
              className="h-6 w-8 cursor-pointer border-0 bg-transparent p-0"
            />
            Any colour…
          </label>
        </div>
      )}
    </div>
  );
}

/** "+ New person": people are names to assign tasks to, not accounts. */
function AddPerson({ count, names }: { count: number; names: string[] }) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    if (!names.includes(n.toLowerCase())) {
      await kedo.createPerson(n, personColor(count));
      await qc.invalidateQueries({ queryKey: qk.people });
    }
    setName("");
    setAdding(false);
  }
  return adding ? (
    <form onSubmit={submit} className="px-1 pt-1">
      <Input
        autoFocus
        aria-label="New person's name"
        placeholder="Name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && setAdding(false)}
        onBlur={() => !name && setAdding(false)}
      />
    </form>
  ) : (
    <button
      type="button"
      className="rounded-md px-2 py-1 text-left text-muted hover:bg-ground hover:text-ink"
      onClick={() => setAdding(true)}
    >
      + New person
    </button>
  );
}

/** One entry for all trackers: their page lists, pins and logs them, however many there are. */
function TrackersSection() {
  const trackers = useTrackers().data ?? [];
  return (
    <Link
      to="/trackers"
      className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-ground"
      activeProps={{ className: "bg-accent-soft" }}
      activeOptions={{ exact: false }}
    >
      <span className="flex-1">Trackers</span>
      <span className="text-[11px] text-muted tabular-nums">{trackers.length}</span>
    </Link>
  );
}
