// The workspace menus. Two parts: what isn't about the workspace in use (the
// files on this computer and an add-on's places to switch to, New workspace…,
// Open…: AppItems) and what is (Save a copy…, Show in Finder, an add-on's
// actions, Close workspace: WorkspaceItems). On the desktop they are the kedo
// menu left of the tabs and the open tab's ▾ (TabStrip.tsx, FrameMenus.tsx); in
// a browser page, the workspace's button in the top bar, with both.

import { FileStore } from "@kedo/client";
import { Check, ChevronDown, FileText } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { type Act, addons } from "@/lib/addons";
import { fileName, leaveWorkspace, openFile, recentFiles } from "@/lib/connections";
import { desktop, files } from "@/lib/desktop";
import { connection, flushWrites, inFile, kedo, saveAgain, useSaving, workspaceName } from "@/lib/kedo";
import { toast } from "@/lib/store";
import { cn } from "@/lib/utils";
import { newWorkspaceFile, openWorkspaceFile } from "@/routes/Start";

/** Leaves this workspace for another once every change is written. */
export const leaveFor = (go: () => void) => void flushWrites().finally(go);

const noLabel = () => ({ name: workspaceName, title: workspaceName, icon: null });

/** Closes on a click outside `box` and on Escape, while `open`. */
export function useDismiss(open: boolean, close: () => void, box: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => !box.current?.contains(e.target as Node) && close();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", outside);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("keydown", esc);
    };
  }, [open, close, box]);
}

/** A menu item's run: closes the menu, runs it, says what went wrong. */
export const makeAct =
  (close: () => void): Act =>
  (f) =>
  () => {
    close();
    void Promise.resolve()
      .then(f)
      .catch((e) => toast(String(e)));
  };

/** The workspace's name, title and icon (a file, or as its add-on says). */
export function useWorkspaceLabel() {
  const label = (addons.workspaceMenu?.useLabel ?? noLabel)();
  return inFile
    ? {
        name: workspaceName,
        title: connection.path ?? "",
        icon: <FileText size={15} aria-hidden className="shrink-0 text-accent" />,
      }
    : label;
}

/**
 * Not about the workspace in use: the places to switch to (files on this
 * computer, an add-on's), New workspace…, Open…. On the desktop the kedo menu
 * left of the tabs (TabStrip.tsx, shown by FrameMenus.tsx).
 */
export function AppItems({ act }: { act: Act }) {
  const menu = addons.workspaceMenu;
  return (
    <>
      {desktop && <Heading>Files on this computer</Heading>}
      {(desktop ? recentFiles() : []).map((c) => (
        <Item
          key={c.id}
          current={c.id === connection.id}
          onClick={act(() => c.id !== connection.id && leaveFor(() => openFile(c.path ?? "")))}
        >
          <span className="font-semibold">{fileName(c.path ?? "")}</span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-muted">
            {(c.path ?? "").replace(/[\\/][^\\/]*$/, "")}
          </span>
        </Item>
      ))}
      {menu && <menu.Places act={act} />}
      {desktop && (
        <>
          <div className="my-1 h-px bg-line" />
          <Action onClick={act(newWorkspaceFile)}>New workspace…</Action>
          <Action onClick={act(openWorkspaceFile)}>Open…</Action>
        </>
      )}
    </>
  );
}

/** About the workspace in use: Save a copy…, Show in Finder, an add-on's, Close workspace. On the desktop the open tab's ▾. */
export function WorkspaceItems({ act }: { act: Act }) {
  const menu = addons.workspaceMenu;
  return (
    <>
      {inFile && (
        <>
          <Action
            onClick={act(async () => {
              const path = await files.pickSave(`${workspaceName} copy.kedo`);
              if (!path || !(kedo instanceof FileStore)) return;
              await files.write(path, kedo.toText());
              toast(`Saved a copy: ${fileName(path)} (you're still in ${workspaceName})`);
            })}
          >
            Save a copy…
          </Action>
          <Action onClick={act(() => files.reveal(connection.path ?? ""))}>Show in Finder</Action>
        </>
      )}
      {menu && <menu.Actions act={act} />}
      {desktop && <Action onClick={act(() => leaveFor(leaveWorkspace))}>Close workspace</Action>}
    </>
  );
}

/** The menu's box, under what opened it. */
export const menuBox =
  "z-50 flex w-[380px] flex-col gap-0.5 rounded-lg border border-line bg-panel p-2 text-[13px] shadow-lg";

/** Without tabs (a browser page): the workspace in the top bar, and its menu with both parts. */
export function WorkspaceMenu() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, box);
  const { name, title, icon } = useWorkspaceLabel();
  const act = makeAct(close);
  return (
    <div ref={box} className="relative flex shrink-0 items-center gap-2">
      <button
        type="button"
        aria-label={`Workspace: ${name}`}
        aria-expanded={open}
        title={title}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 rounded-md border border-transparent px-2 py-1 text-[14px] font-semibold hover:border-line hover:bg-ground"
      >
        {icon}
        <span className="max-w-[220px] truncate">{name}</span>
        <ChevronDown size={12} aria-hidden className="shrink-0 text-muted" />
      </button>
      {inFile && <SaveState />}
      {open && (
        <div role="dialog" aria-label="Workspaces" className={cn("absolute top-9 left-0", menuBox)}>
          <AppItems act={act} />
          <div className="my-1 h-px bg-line" />
          <WorkspaceItems act={act} />
        </div>
      )}
    </div>
  );
}

/** "Saved", "Saving…", or why it couldn't, with Try again. */
export function SaveState() {
  const s = useSaving();
  if (s.state === "failed")
    return (
      <span role="alert" className="flex items-center gap-1.5 text-[12px] text-now">
        <span className="h-[7px] w-[7px] rounded-full bg-now" aria-hidden />
        Couldn't save: {s.error}
        <button type="button" className="font-medium underline" onClick={() => void saveAgain().catch(() => {})}>
          Try again
        </button>
      </span>
    );
  return (
    <span
      role="status"
      className={cn("flex items-center gap-1.5 text-[12px]", s.state === "saving" ? "text-amber-700" : "text-muted")}
    >
      <span
        className={cn("h-[7px] w-[7px] rounded-full", s.state === "saving" ? "bg-amber-600" : "bg-muted")}
        aria-hidden
      />
      {s.state === "saving" ? "Saving…" : "Saved"}
    </span>
  );
}

export const Heading = ({ children }: { children: React.ReactNode }) => (
  <div className="px-2 pt-1.5 pb-0.5 text-[11px] font-semibold tracking-wide text-muted uppercase">{children}</div>
);

export function Item({
  current,
  onClick,
  children,
}: {
  current: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-current={current || undefined}
      onClick={onClick}
      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-ground"
    >
      <span className="w-3.5 shrink-0 text-accent">{current && <Check size={13} aria-hidden />}</span>
      {children}
    </button>
  );
}

export const Action = ({ onClick, children }: { onClick: () => void; children: React.ReactNode }) => (
  <button type="button" onClick={onClick} className="rounded-md px-2 py-1.5 text-left hover:bg-ground">
    {children}
  </button>
);
