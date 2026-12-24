// The workspace in use, and the app's query hooks. In the desktop app a
// workspace is a .kedo file (FileStore); an add-on can keep one elsewhere
// (lib/addons.ts openStore). Everything reads and writes through `kedo`, the
// same KedoStore either way.
import { FileStore, type KedoStore, type Persist, parseWorkspace, WorkspaceConflict } from "@kedo/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { addons } from "./addons";
import { type Connection, chosenConnection, FIRST, fileName, isFile } from "./connections";
import { desktop, files } from "./desktop";
import { tabKey } from "./tabs";

// Which workspace this page shows: set once by pickWorkspace(), before anything else reads them.

/** The saved workspace in use. */
export let connection: Connection = { id: FIRST, url: "" };
/** The workspace is a .kedo file. */
export let inFile = false;
/** The desktop app with no workspace chosen: the start screen. */
export let chooseWorkspace = false;
/** The workspace's data. For a file, set by openWorkspace() before the app shows. */
export let kedo: KedoStore = new FileStore();
/** "Family" (a file), else where it's kept. */
export let workspaceName = "";

/**
 * Which workspace this page shows: in the desktop app, its tab's (each tab's
 * frame is one workspace: lib/tabs.ts), else the start screen; in a browser,
 * the one an add-on keeps.
 */
export function pickWorkspace(): void {
  const chosen = desktop && tabKey ? chosenConnection() : null;
  const web = !desktop ? addons.webConnection?.() : undefined;
  chooseWorkspace = desktop ? !chosen : !web;
  connection = (desktop ? chosen : web) ?? { id: FIRST, url: "" };
  inFile = isFile(connection);
  workspaceName = inFile ? fileName(connection.path ?? "") : connection.url;
}

// ---- a .kedo file: open it, and say how saving goes ----

export type SaveState = { state: "saved" | "saving" } | { state: "failed"; error: string };
export const useSaving = create<SaveState>(() => ({ state: "saved" }));

/**
 * Writes the file through the desktop app (which checks it wasn't changed
 * elsewhere meanwhile), and tells the top bar.
 */
function persistTo(path: string): Persist {
  return {
    async write(text) {
      useSaving.setState({ state: "saving" });
      try {
        await files.write(path, text);
        useSaving.setState({ state: "saved" });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // Changed elsewhere: the store takes it, runs its changes again, writes again.
        if (msg.startsWith("conflict\n")) throw new WorkspaceConflict(msg.slice("conflict\n".length));
        useSaving.setState({ state: "failed", error: msg });
        throw e;
      }
    },
    changed: () => files.changed(path),
  };
}

/** Waits until the file has every change (before leaving it for another workspace). */
export async function flushWrites(): Promise<void> {
  if (kedo instanceof FileStore) await kedo.flush();
}

/** Writes the file again after a failed write (the changes are still in memory). */
export async function saveAgain(): Promise<void> {
  if (kedo instanceof FileStore) await kedo.save();
}

/**
 * Opens the workspace (before the app shows): a file is read, "missing" when
 * it isn't there any more (moved, renamed, a disk not connected), else what
 * went wrong; another kind, its add-on's store.
 */
export async function openWorkspace(): Promise<"ready" | "missing" | { error: string }> {
  if (!inFile) {
    if (addons.openStore) kedo = addons.openStore(connection);
    return "ready";
  }
  if (!connection.path) return "ready";
  try {
    const text = await files.read(connection.path);
    kedo = new FileStore(parseWorkspace(text), persistTo(connection.path));
    return "ready";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return msg === "missing" ? "missing" : { error: msg };
  }
}

export const qk = {
  projects: ["projects"] as const,
  people: ["people"] as const,
  tags: ["tags"] as const,
  trackers: ["trackers"] as const,
  entries: ["entries"] as const,
};

export function useProjects() {
  return useQuery({ queryKey: qk.projects, queryFn: () => kedo.listProjects() });
}

export function useCreateProject() {
  const qc = useQueryClient();
  return useMutation({
    // New projects start at the next full hour.
    mutationFn: (name: string) => kedo.createProject({ name, startAt: Math.ceil(Date.now() / 3_600_000) * 60 }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.projects }),
    onSettled: () => addons.projectsChanged?.(qc),
  });
}

export function useRenameProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => kedo.updateProject(id, { name }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.projects }),
  });
}

export function useDeleteProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => kedo.deleteProject(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.projects }),
    onSettled: () => addons.projectsChanged?.(qc),
  });
}

export function usePeople() {
  return useQuery({ queryKey: qk.people, queryFn: () => kedo.listPeople() });
}
