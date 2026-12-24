// The desktop app's native side (src-tauri). In a web browser `desktop` is null.
// .kedo workspace files (src-tauri/src/workspace.rs): read, write
// safely, which ones exist, the ones the system asked to open, Show in Finder,
// and the Open / Save dialogs.
import "./tabs"; // first: a tab's frame takes the native side from the window
import { invoke } from "@tauri-apps/api/core";

export const desktop = (window as { __KEDO_DESKTOP__?: { files?: boolean } }).__KEDO_DESKTOP__ ?? null;

const KEDO = [{ name: "kedo workspace", extensions: ["kedo"] }];

export const files = {
  /** The file's text; throws "missing" when there's none. */
  read: (path: string) => invoke<string>("read_workspace", { path }),
  /** Throws "conflict\n<the file's text>" when it changed elsewhere since read or written here. */
  write: (path: string, text: string) => invoke<void>("write_workspace", { path, text }),
  /** The file's text if it changed elsewhere since read or written here; else null. */
  changed: (path: string) => invoke<string | null>("workspace_changed", { path }),
  /** Tells the kedo command which file is open (null: none), so it works on the same one. */
  setOpen: (file: string | null) => invoke<void>("set_app_workspace", { file }),
  exist: (paths: string[]) => invoke<boolean[]>("workspaces_exist", { paths }),
  /** Files the system asked kedo to open (double-click), each once. */
  opened: () => invoke<string[]>("opened_files"),
  reveal: (path: string) => invoke<void>("reveal_file", { path }),
  /** A file to open while kedo runs (double-click on macOS). */
  onOpen: async (cb: (path: string) => void) => {
    const { listen } = await import("@tauri-apps/api/event");
    return listen<string>("kedo://open-file", (e) => cb(e.payload));
  },
  /** The Open dialog for .kedo files; null when cancelled. */
  pickOpen: async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const p = await open({ filters: KEDO });
    return typeof p === "string" ? p : null;
  },
  /** The Save dialog, in Documents, with this name; null when cancelled. Always ends in .kedo. */
  pickSave: async (name: string) => {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const { documentDir, join } = await import("@tauri-apps/api/path");
    const p = await save({ defaultPath: await join(await documentDir(), name), filters: KEDO });
    if (!p) return null;
    return /\.kedo$/i.test(p) ? p : `${p}.kedo`;
  },
};

/** The window around the tabs (routes/TabStrip.tsx). */
export const windowSide = {
  /** The window's title: "<the open tab> — kedo" (the channel's name). */
  setTitle: (title: string) => invoke<void>("set_window_title", { title }),
  /** The menu's tab items (macOS: File › New Tab ⌘T, Close Tab ⌘W; Window › Show Next / Previous Tab). */
  onMenu: async (cb: (action: "new" | "close" | "next" | "previous") => void) => {
    const { listen } = await import("@tauri-apps/api/event");
    return listen<"new" | "close" | "next" | "previous">("kedo://tab", (e) => cb(e.payload));
  },
};

/** The `kedo` command shipped inside the app (src-tauri/src/cli.rs). */
export interface CliStatus {
  /** kedo, kedo-test or kedo-dev (this channel's). */
  name: string;
  path: string;
  bundled: boolean;
  installed: boolean;
  onPath: boolean;
  /** Something else, not kedo's, is at `path`. */
  other: boolean;
}

export const cli = {
  status: () => invoke<CliStatus>("cli_status"),
  install: () => invoke<CliStatus>("install_cli"),
  remove: () => invoke<CliStatus>("remove_cli"),
};

/**
 * Opens a web page outside kedo: the default browser in the desktop app, a new
 * tab on the web. `url` may be a promise (a link the server makes): on the web
 * the tab opens at once, while the click still counts, and goes there when it
 * comes.
 */
export async function openLink(url: string | Promise<string>): Promise<void> {
  if (desktop) return invoke<void>("open_link", { url: await url });
  if (typeof url === "string") {
    window.open(url, "_blank", "noopener");
    return;
  }
  const tab = window.open("", "_blank");
  try {
    const u = await url;
    if (tab) {
      tab.opener = null;
      tab.location.href = u;
    } else window.location.href = u;
  } catch (e) {
    tab?.close();
    throw e;
  }
}
