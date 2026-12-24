// ~/.config/kedo/config.json (kedo-test/, kedo-dev/ for those channels'
// command, src/build.ts): the saved connections (a .kedo file; or, for an
// add-on, a server, an account's sign-in and the account's workspace in use),
// each with a default project, and which one is in use. Readable by the user only (it holds session tokens).
//
// An older config ({ server, session, defaultProject }) becomes the first
// connection when read, so nobody is signed out.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { appStatePath, PROGRAM } from "./build";

export interface Session {
  token: string;
  record: Record<string, unknown> & { id: string; collectionId: string; collectionName: string };
}

export interface Connection {
  /** What you type: `kedo switch home`, `--connection home`. */
  name: string;
  /** The server ("" for a file). */
  server: string;
  /** A .kedo file: `kedo open`. */
  file?: string;
  session?: Session;
  /** The account's email, for the list. */
  email?: string;
  /** Project id used when a command names none (`kedo use`). */
  defaultProject?: string;
  /** The account's workspace in use (`kedo workspace`): its id; none: the account's first. */
  workspace?: string;
}

export interface Config {
  connections: Connection[];
  /** The name of the connection in use; none: follow the desktop app's open file. */
  current?: string;
}

interface OldConfig {
  server?: string;
  session?: Session;
  defaultProject?: string;
}

export const configPath = () =>
  process.env.KEDO_CONFIG ?? join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), PROGRAM, "config.json");

export function readConfig(): Config {
  const p = configPath();
  if (!existsSync(p)) return { connections: [] };
  let raw: Config & OldConfig;
  try {
    raw = JSON.parse(readFileSync(p, "utf8")) as Config & OldConfig;
  } catch {
    throw new Error(`Can't read ${p}: it is not valid JSON. Fix or delete it.`);
  }
  if (Array.isArray(raw.connections)) return raw;
  // The older shape: one server and one sign-in.
  if (!raw.server && !raw.session) return { connections: [] };
  const server = raw.server ?? "";
  const first: Connection = {
    name: nameFor(server, []),
    server,
    session: raw.session,
    email: typeof raw.session?.record.email === "string" ? raw.session.record.email : undefined,
    defaultProject: raw.defaultProject,
  };
  return { connections: [first], current: first.name };
}

export function writeConfig(c: Config): void {
  const p = configPath();
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  writeFileSync(p, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });
  chmodSync(p, 0o600);
}

/** A short name for a new connection: the server's host ("kedo.example.com", "localhost"), made unique. */
export function nameFor(server: string, taken: readonly Connection[]): string {
  let base = "kedo";
  try {
    const h = new URL(server).hostname;
    base = h === "127.0.0.1" || h === "::1" ? "localhost" : h;
  } catch {}
  let name = base;
  for (let i = 2; taken.some((c) => c.name === name); i++) name = `${base}-${i}`;
  return name;
}

export const sameServer = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/** A name for a file's connection: "Family" for ~/Documents/Family.kedo, made unique. */
export function nameForFile(file: string, taken: readonly Connection[]): string {
  const base = (file.split(/[\\/]/).pop() ?? "file").replace(/\.kedo$/i, "") || "file";
  let name = base;
  for (let i = 2; taken.some((c) => c.name === name); i++) name = `${base}-${i}`;
  return name;
}

/** The file the desktop app has open, if any (and it's there). */
export function appFile(): string | null {
  try {
    const { file } = JSON.parse(readFileSync(appStatePath(), "utf8")) as { file?: string | null };
    return file && existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

/** A connection by name (or a unique start of it), email, server address or file. */
export function findConnection(cfg: Config, ref: string): Connection | undefined {
  const r = ref.trim().toLowerCase();
  const all = cfg.connections;
  return (
    all.find((c) => c.name.toLowerCase() === r) ??
    all.find((c) => c.email?.toLowerCase() === r) ??
    all.find((c) => !c.file && sameServer(c.server.toLowerCase(), r)) ??
    all.find((c) => c.file?.toLowerCase() === r) ??
    (() => {
      const m = all.filter((c) => c.name.toLowerCase().startsWith(r));
      return m.length === 1 ? m[0] : undefined;
    })()
  );
}

/** Writes back one connection (by name). */
export function saveConnection(conn: Connection): void {
  const cfg = readConfig();
  writeConfig({
    ...cfg,
    connections: cfg.connections.map((c) => (c.name === conn.name ? conn : c)),
  });
}
