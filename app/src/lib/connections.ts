// Saved workspaces ("connections"): a .kedo file on this computer, or a
// workspace an add-on keeps elsewhere (lib/addons.ts; an account, with
// several workspaces). Switching reloads the page, which also drops the other
// workspace's cached data. The files are the Recent list. Kept in the app's
// storage, per build channel.
//
// In the desktop app each workspace is a tab (lib/tabs.ts): there, switching,
// opening a file and closing a workspace ask the tab strip instead of reloading.
//
// What a tab shows is a place: the connection, and for an account which of its
// workspaces ("c1~<workspace id>"; just "c1": the one used last, else its first).
import { tabConnection, tabKey, toStrip } from "./tabs";

export interface Connection {
  id: string;
  /** "file": a .kedo file (`path`); else an account on the server at `url`. */
  kind?: "cloud" | "file";
  /** The server; "" for a file. */
  url: string;
  /** The .kedo file. */
  path?: string;
  /** When the file was last opened (Recent's order). */
  openedAt?: number;
  /** Filled in after signing in, for the list. */
  email?: string;
  name?: string;
  /** An account's workspaces, as last seen (for tabs and menus). */
  workspaces?: { id: string; name: string }[];
  /** The account's workspace used last. */
  workspace?: string;
}

/** Where a tab is: a connection, and an account's workspace. */
export const place = (conn: string, workspace?: string | null) => (workspace ? `${conn}~${workspace}` : conn);
export function splitPlace(p: string): { conn: string; workspace: string | null } {
  const i = p.indexOf("~");
  return i < 0 ? { conn: p, workspace: null } : { conn: p.slice(0, i), workspace: p.slice(i + 1) || null };
}

const LIST = "kedo.connections";
const CURRENT = "kedo.connection";
/** The first connection's id (it keeps the older, unprefixed keys). */
export const FIRST = "c1";

/** The saved connections as they are (none made). */
export function readConnections(): Connection[] {
  return read();
}
/** Keeps this list of connections. */
export function writeConnections(list: Connection[]) {
  write(list);
}

function read(): Connection[] {
  try {
    const list = JSON.parse(localStorage.getItem(LIST) ?? "[]") as Connection[];
    if (Array.isArray(list) && list.length) return list;
  } catch {}
  return [];
}
function write(list: Connection[]) {
  localStorage.setItem(LIST, JSON.stringify(list));
}

/** All saved connections; the first is created from what kedo used before (not in the desktop app: builtIn ""). */
export function connections(builtIn: string): Connection[] {
  const list = read();
  if (list.length || !builtIn) return list;
  const first = { id: FIRST, url: localStorage.getItem("kedo.serverUrl") || builtIn };
  write([first]);
  return [first];
}

export function currentConnection(builtIn: string): Connection {
  const list = connections(builtIn);
  const id = localStorage.getItem(CURRENT);
  return list.find((c) => c.id === id) ?? (list[0] as Connection);
}

/** The tab's connection, else the current one. */
const chosenId = () =>
  tabKey ? (tabConnection ? splitPlace(tabConnection).conn : null) : localStorage.getItem(CURRENT);

/** The connection chosen as current, if any (the desktop app shows its start screen without one): a tab's. */
export function chosenConnection(): Connection | null {
  const id = chosenId();
  return read().find((c) => c.id === id) ?? null;
}

/** The account's workspace to show: the tab's, else the one used last (null: its first). */
export function chosenWorkspace(c: Connection): string | null {
  if (tabKey && tabConnection) {
    const p = splitPlace(tabConnection);
    if (p.conn === c.id && p.workspace) return p.workspace;
  }
  return c.workspace ?? null;
}

/** The saved connection with this id (or place). */
export function connectionById(id: string): Connection | undefined {
  const conn = splitPlace(id).conn;
  return read().find((c) => c.id === conn);
}

/** The current connection's id, without creating anything (store.ts names itself with it). */
export function currentConnectionId(): string {
  const list = read();
  const id = chosenId();
  return list.find((c) => c.id === id)?.id ?? list[0]?.id ?? FIRST;
}

/** A workspace's name, as last seen; null when not known. */
export function workspaceNameAt(p: string): string | null {
  const { conn, workspace } = splitPlace(p);
  const c = read().find((x) => x.id === conn);
  const id = workspace ?? c?.workspace;
  return c?.workspaces?.find((w) => w.id === id)?.name ?? null;
}

/** Where this connection's remembered UI choices are kept (store.ts). */
export const uiKey = (id: string) => (id === FIRST ? "kedo.ui" : `kedo.ui:${id}`);

export function updateConnection(builtIn: string, id: string, patch: Partial<Connection>) {
  write(connections(builtIn).map((c) => (c.id === id ? { ...c, ...patch } : c)));
}

/**
 * Switch to a saved connection (and for an account, one of its workspaces).
 * Opens the start page: the address in use (a project, a tracker) belongs to
 * the other workspace.
 */
export function switchConnection(id: string, workspace?: string | null) {
  localStorage.setItem(CURRENT, id);
  if (workspace) write(read().map((c) => (c.id === id ? { ...c, workspace } : c)));
  if (tabKey) toStrip({ type: "kedo:open", id: place(id, workspace) });
  else window.location.assign("/");
}

/**
 * The workspaces an account has, and the one in use, as seen now (for tabs and
 * menus; the one in use is the one opened next time).
 */
export function noteWorkspaces(id: string, list: { id: string; name: string }[] | null, inUse?: string) {
  write(
    read().map((c) =>
      c.id === id
        ? {
            ...c,
            ...(list ? { workspaces: list.map((w) => ({ id: w.id, name: w.name })) } : {}),
            ...(inUse ? { workspace: inUse } : {}),
          }
        : c,
    ),
  );
}

// ---- .kedo files (desktop app) ----

export const isFile = (c: Connection) => c.kind === "file";

/** "~/Documents/Family.kedo" → "Family". */
export function fileName(path: string): string {
  return (path.split(/[\\/]/).pop() ?? path).replace(/\.kedo$/i, "");
}

/** The files opened before, most recent first. */
export function recentFiles(): Connection[] {
  return read()
    .filter(isFile)
    .sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0));
}

/** Opens a .kedo file: its Recent entry (made if new) becomes current; reloads (in a tab: asks the strip). */
export function openFile(path: string) {
  switchConnection(rememberFile(path));
}

/** A .kedo file's Recent entry (made if new), marked as opened now; its id. */
export function rememberFile(path: string): string {
  const list = read();
  const now = Date.now();
  const found = list.find((c) => isFile(c) && c.path === path);
  const id = found?.id ?? `f${now.toString(36)}`;
  write(
    found
      ? list.map((c) => (c.id === id ? { ...c, openedAt: now } : c))
      : [...list, { id, kind: "file", url: "", path, openedAt: now }],
  );
  return id;
}

/** Points a Recent entry at the file's new place (Locate…). */
export function moveFile(id: string, path: string) {
  write(read().map((c) => (c.id === id ? { ...c, path } : c)));
}

/** Takes a file off Recent (the file itself stays). Its remembered choices go too. */
export function forgetFile(id: string) {
  write(read().filter((c) => c.id !== id));
  localStorage.removeItem(uiKey(id));
  if (localStorage.getItem(CURRENT) === id) localStorage.removeItem(CURRENT);
}

/** No workspace in use: the desktop app shows its start screen. */
export function leaveWorkspace() {
  localStorage.removeItem(CURRENT);
  if (tabKey) toStrip({ type: "kedo:leave" });
  else window.location.assign("/");
}
