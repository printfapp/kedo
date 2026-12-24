// The workspace menu, beside "kedo" in the top bar: the workspace in use and,
// for a file, whether it's saved; the files on this computer to switch to;
// New workspace…, Open…, Save a copy…, Show in Finder, Close workspace. An
// add-on adds its own places and actions (lib/addons.ts workspaceMenu).

import { FileStore } from "@kedo/client";
import { Check, ChevronDown, FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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

export function WorkspaceMenu() {
  const [open, setOpen] = useState(false);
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
  const menu = addons.workspaceMenu;
  const label = (menu?.useLabel ?? noLabel)();
  const name = inFile ? workspaceName : label.name;
  const act: Act = (f) => () => {
    setOpen(false);
    void Promise.resolve()
      .then(f)
      .catch((e) => toast(String(e)));
  };
  return (
    <div ref={box} className="relative flex shrink-0 items-center gap-2">
      <button
        type="button"
        aria-label={`Workspace: ${name}`}
        aria-expanded={open}
        title={inFile ? connection.path : label.title}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 rounded-md border border-transparent px-2 py-1 text-[14px] font-semibold hover:border-line hover:bg-ground"
      >
        {inFile ? <FileText size={15} aria-hidden className="shrink-0 text-accent" /> : label.icon}
        <span className="max-w-[220px] truncate">{name}</span>
        <ChevronDown size={12} aria-hidden className="shrink-0 text-muted" />
      </button>
      {inFile && <SaveState />}
      {open && (
        <div
          role="dialog"
          aria-label="Workspaces"
          className="absolute top-9 left-0 z-50 flex w-[380px] flex-col gap-0.5 rounded-lg border border-line bg-panel p-2 text-[13px] shadow-lg"
        >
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
          <div className="my-1 h-px bg-line" />
          {desktop && <Action onClick={act(newWorkspaceFile)}>New workspace…</Action>}
          {desktop && <Action onClick={act(openWorkspaceFile)}>Open…</Action>}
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
        </div>
      )}
    </div>
  );
}

/** "Saved", "Saving…", or why it couldn't, with Try again. */
function SaveState() {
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
