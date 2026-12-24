// What `kedo` can be given beyond .kedo files (src/addons.ts fills it in
// before main runs; a build without it, src/addons.none.ts, works on files
// only): workspaces kept elsewhere, how they're picked, opened and named, and
// commands of their own.
import { resolve } from "node:path";
import type { KedoStore } from "@kedo/client";
import type { Config, Connection } from "./config";

export class UsageError extends Error {}

/** Which workspace a command works on. */
export interface Target {
  /** The saved connection used, if any (none: a file given by --file, or a workspace the add-on found). */
  conn?: Connection;
  /** A .kedo file. */
  file?: string;
  /** The file is the one open in the kedo app (nothing else picked). */
  viaApp?: boolean;
  /** Where the add-on keeps it (its server), and which of an account's workspaces. */
  server?: string;
  workspace?: string;
}

export const fileTarget = (conn: Connection | undefined, file: string, viaApp = false): Target => ({
  conn,
  server: "",
  file: resolve(file),
  viaApp,
});

/** The global flags given (`--file`, `--connection`, and the add-on's). */
export type Flags = Record<string, string | undefined>;

export interface CliAddon {
  /** Its global flags (`--server`), besides --file and --connection. */
  flags: string[];
  /** Lines for `kedo help`, after `open`; and its "Which workspace" sentence instead of the files-only one. */
  help: string[];
  which: string;
  /** A flag or the environment names one of its workspaces (then the app's open file isn't followed). */
  asked(flags: Flags): boolean;
  /** Its workspace from a saved connection that isn't a file. */
  fromConnection(conn: Connection): Target;
  /** Its workspace when no file is: from the flags, the environment, or `picked` (a saved one); null: none. */
  pick(flags: Flags, cfg: Config, picked: Connection | undefined): Target | null;
  /** Checks the flags against the target picked (an account's --workspace on a file…), and adds them. */
  refine(t: Target, flags: Flags): Target;
  /** What to say when there's no workspace at all. */
  noWorkspace: string;
  /** What to say when nothing is saved. */
  noConnections: string;
  /** Opens one of its workspaces. */
  open(t: Target): Promise<KedoStore>;
  /** "home (kim@example.com on https://…)"; its line in `kedo connections`; what logout says. */
  describe(c: Connection): string;
  listLine(c: Connection): string;
  loggedOut(c: Connection, many: boolean): string;
  /** `kedo whoami` on one of its workspaces. */
  whoami(t: Target, store: KedoStore, many: boolean): Promise<string>;
  /** Commands of its own before a workspace is opened (they take --connection as --name). */
  before: Record<string, (argv: string[]) => Promise<string>>;
  /** Commands of its own on the workspace in use. */
  on: Record<string, (t: Target, store: KedoStore, argv: string[], json: boolean) => Promise<string>>;
  /**
   * `kedo copy-to <connection>` into one of its workspaces: the store to copy
   * into (a new workspace, or `into`), where that is (said after), and how to
   * take it back if the copy fails.
   */
  copyTo(
    from: Target,
    source: KedoStore,
    to: Target,
    into: string | undefined,
  ): Promise<{ store: KedoStore; where: () => Promise<string>; undo?: () => Promise<void> }>;
}

export let addon: CliAddon | null = null;

/** Called by src/addons.ts, before main runs. */
export function setAddon(a: CliAddon): void {
  addon = a;
}
