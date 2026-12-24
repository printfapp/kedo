// `kedo`: the command-line client. Every data command is an @kedo/ops
// operation; flags come from its zod schema (camelCase → --kebab-case), and a
// few positional arguments per command keep everyday use short.
//
//   kedo open ~/Documents/Family.kedo · kedo --file plan.kedo today
//   (nothing picked: the file open in the kedo app)
//   kedo today | kedo agenda tomorrow --days 3
//   kedo add "Buy groceries 40m @alex #errands !sat 10:30" "Cook rice 30m >Buy groceries"
//   kedo done 1.2 · kedo log poop 10m · kedo report week · kedo mcp
//
// An add-on (src/addon.ts) can keep workspaces elsewhere and add commands.
// Its build first: it's set before main runs.
import "@addons";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { copyWorkspace, FileStore, type KedoStore, newWorkspace } from "@kedo/client";
import { createFile, openFile } from "@kedo/client/node";
import { type Ctx, findProject, OPS, type Op, OpError } from "@kedo/ops";
import { z } from "zod";
import { addon, type Flags, fileTarget, type Target, UsageError } from "./addon";
import { PROGRAM, VERSION } from "./build";
import {
  appFile,
  type Connection,
  configPath,
  findConnection,
  nameForFile,
  readConfig,
  saveConnection,
  writeConfig,
} from "./config";
import { serveMcp } from "./mcp";

/** Positional arguments per command; the last one may take the rest. */
const POSITIONAL: Record<string, { names: string[]; rest?: boolean }> = {
  agenda: { names: ["date"] },
  tasks: { names: ["filter"] },
  add: { names: ["lines"], rest: true },
  update: { names: ["task"] },
  done: { names: ["task"] },
  check: { names: ["task", "item"] },
  link: { names: ["before", "after"] },
  unlink: { names: ["before", "after"] },
  delete: { names: ["task"] },
  start: { names: ["task"] },
  log: { names: ["task", "time"], rest: true },
  track: { names: ["line"], rest: true },
  "add-trackers": { names: ["set"] },
  entries: { names: ["day"] },
  report: { names: ["range"] },
  import: { names: ["file"] },
  "new-project": { names: ["name"] },
};
const ALIASES: Record<string, string> = { today: "agenda", ls: "tasks", rm: "delete", set: "update" };

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

type Prop = { type?: string; enum?: unknown[]; description?: string; items?: { type?: string } };
const propsOf = (op: Op) => {
  const js = z.toJSONSchema(op.input) as { properties?: Record<string, Prop>; required?: string[] };
  return { props: js.properties ?? {}, required: new Set(js.required ?? []) };
};

function parseOpArgs(op: Op, argv: string[]): Record<string, unknown> {
  const { props } = propsOf(op);
  const options: Record<string, { type: "string" | "boolean"; multiple?: boolean }> = {};
  for (const [k, p] of Object.entries(props))
    options[kebab(k)] = { type: p.type === "boolean" ? "boolean" : "string", multiple: p.type === "array" };
  if (op.name === "import") options.file = { type: "string" };
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError(`${(e as Error).message}. See: kedo help ${op.name}`);
  }
  const input: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(props)) {
    const v = parsed.values[kebab(k)];
    if (v === undefined) continue;
    input[k] = p.type === "integer" || p.type === "number" ? Number(v) : v;
  }
  const pos = POSITIONAL[op.name];
  const rest = [...parsed.positionals];
  pos?.names.forEach((name, i) => {
    if (!rest.length) return;
    const last = i === pos.names.length - 1;
    if (last && pos.rest) {
      const all = rest.splice(0);
      input[name] = props[name]?.type === "array" ? all : all.join(" ");
    } else input[name] = rest.shift();
  });
  if (rest.length) throw new UsageError(`Unexpected argument “${rest[0]}”. See: kedo help ${op.name}`);
  if (op.name === "import") {
    const file = (input.file as string | undefined) ?? (parsed.values.file as string | undefined);
    delete input.file;
    if (!file) throw new UsageError("Give a file: kedo import plan.kedo.yaml (or - for stdin).");
    input.text = readFileSync(file === "-" ? 0 : file, "utf8");
  }
  return input;
}

function usageLine(op: Op): string {
  const pos = POSITIONAL[op.name]?.names ?? [];
  const { props, required } = propsOf(op);
  const args = pos.map((n) => (required.has(n) ? `<${n}>` : `[${n}]`)).join(" ");
  const flags = Object.keys(props)
    .filter((k) => !pos.includes(k) && k !== "text")
    .map((k) => `--${kebab(k)}`);
  return `kedo ${op.name}${args ? ` ${args}` : ""}${flags.length ? ` [${flags.join(" ")}]` : ""}`;
}

function help(name?: string): string {
  if (name) {
    const op = OPS.find((o) => o.name === (ALIASES[name] ?? name));
    if (!op) return `No command “${name}”.\n\n${help()}`;
    const { props } = propsOf(op);
    const flags = Object.entries(props).map(([k, p]) => {
      const kind = p.enum ? p.enum.join("|") : p.type === "array" ? `${p.items?.type ?? "value"} (repeatable)` : p.type;
      return `  --${kebab(k)}  ${kind}${p.description ? `  ${p.description}` : ""}`;
    });
    return `${usageLine(op)}\n\n${op.description}\n\n${flags.join("\n")}\n  --json  print JSON instead of text`;
  }
  const w = Math.max(...OPS.map((o) => o.name.length));
  return [
    `${PROGRAM} ${VERSION} — minute-accurate planning from the command line.`,
    "",
    "Commands:",
    ...OPS.map((o) => `  ${o.name.padEnd(w)}  ${o.title}`),
    "",
    "  open [--new] <file.kedo>           use a .kedo file (--new: make it); saved as a connection",
    ...(addon?.help ?? []),
    "  connections · switch <name>        the saved connections; change the one in use",
    "  switch app                         follow the kedo app again: the file it has open",
    "  logout [name] · whoami             forget a connection; which workspace",
    "  copy-to <file.kedo | connection>   copy everything into another workspace (same-named people, tags,",
    "                                     trackers joined)",
    "  use <project>                      default project for commands that need one",
    "  mcp [--file F | --connection N]    run as an MCP server (stdio) for Claude and other agents",
    "",
    "Aliases: today = agenda, ls = tasks, rm = delete, set = update.",
    "Add --json for machine-readable output. kedo help <command> for details.",
    addon?.which ??
      `Which workspace: --file F.kedo or KEDO_FILE; --connection NAME or KEDO_CONNECTION; else the one picked (kedo open, switch); else the file open in the kedo app. Config: ${configPath()}`,
  ].join("\n");
}

// ---------- which workspace ----------

/**
 * Which workspace: `--file` / KEDO_FILE; `--connection` / KEDO_CONNECTION; the
 * one picked (kedo open, switch); else the file open in the kedo app; else what
 * an add-on has.
 */
function target(flags: Flags): Target {
  const t = pickTarget(flags);
  return addon ? addon.refine(t, flags) : t;
}

function pickTarget(flags: Flags): Target {
  const cfg = readConfig();
  const file = flags["--file"] ?? process.env.KEDO_FILE;
  if (file)
    return fileTarget(
      cfg.connections.find((c) => c.file === resolve(file)),
      file,
    );
  const name = flags["--connection"] ?? process.env.KEDO_CONNECTION;
  if (name) {
    const conn = findConnection(cfg, name);
    if (!conn) throw new UsageError(`No connection “${name}”. See: kedo connections`);
    if (conn.file) return fileTarget(conn, conn.file);
    if (!addon) throw new UsageError(`${conn.name} isn't a .kedo file. See: kedo connections`);
    return addon.fromConnection(conn);
  }
  const asked = addon?.asked(flags) ?? false;
  const picked = cfg.connections.find((c) => c.name === cfg.current);
  if (picked?.file && !asked) return fileTarget(picked, picked.file);
  const inApp = picked || asked ? null : appFile();
  if (inApp)
    return fileTarget(
      cfg.connections.find((c) => c.file === inApp),
      inApp,
      true,
    );
  const theirs = addon?.pick(flags, cfg, picked);
  if (theirs) return theirs;
  throw new UsageError(
    addon?.noWorkspace ?? "No workspace: open a .kedo file in the kedo app, or `kedo open <file.kedo>`.",
  );
}

const describeConn = (c: Connection) => (c.file ? `${c.name} (${c.file})` : (addon?.describe(c) ?? c.name));

/** The workspace's store: the file, or the add-on's. One per workspace for a long-running MCP server. */
const stores = new Map<string, Promise<KedoStore>>();
function storeFor(t: Target, mcp = false): Promise<KedoStore> {
  const key = JSON.stringify([
    t.file ?? "",
    t.conn?.name ?? "",
    t.server ?? "",
    t.workspace ?? t.conn?.workspace ?? "",
  ]);
  let s = stores.get(key);
  if (!s) {
    s = t.file
      ? openFile(t.file, { checkOnRead: mcp }).catch((e) => {
          stores.delete(key);
          throw new OpError(
            "not_found",
            `${(e as Error).message}${t.viaApp ? " (the file open in the kedo app)" : ""}`,
          );
        })
      : addon
        ? addon.open(t)
        : Promise.reject(new UsageError("Only .kedo files here."));
    stores.set(key, s);
  }
  return s;
}

function ctxFor(c: KedoStore, t: Target): Ctx {
  return {
    c,
    now: () => Math.floor(Date.now() / 60000),
    tz: process.env.KEDO_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone,
    defaultProject: t.conn?.defaultProject ?? null,
  };
}

/**
 * `kedo copy-to <file.kedo | connection>`: copies the workspace in use into
 * another: a saved connection by name (a file; or the add-on's, which may take
 * `--into`), else a file (a new one is made; one that's there gets it added).
 */
async function copyTo(from: Target, source: KedoStore, dest: string, into?: string): Promise<string> {
  if (!dest) throw new UsageError("Give where: kedo copy-to <file.kedo | connection>. See: kedo connections");
  const conn = findConnection(readConfig(), dest);
  const to: Target | null = conn
    ? conn.file
      ? fileTarget(conn, conn.file)
      : (addon?.fromConnection(conn) ?? null)
    : fileTarget(undefined, dest);
  if (!to) throw new UsageError(`${dest} isn't a .kedo file. See: kedo connections`);
  if (to.file && into) throw new UsageError("--into is for an account's workspaces; a .kedo file is one workspace.");
  if (to.file && to.file === from.file) throw new UsageError("That's the workspace in use: copy it somewhere else.");
  let made = false;
  let store: KedoStore;
  let where: (() => Promise<string>) | null = null;
  let undo: (() => Promise<void>) | undefined;
  if (to.file && !existsSync(to.file)) {
    if (!to.file.toLowerCase().endsWith(".kedo"))
      throw new UsageError(`No connection “${dest}”, and it isn't a .kedo file. See: kedo connections`);
    store = new FileStore({ ...newWorkspace(), people: [], trackers: [] });
    made = true;
  } else if (to.file) store = await storeFor(to);
  else {
    if (!addon) throw new UsageError(`${dest} isn't a .kedo file.`);
    ({ store, where, undo } = await addon.copyTo(from, source, to, into));
  }
  let done: Awaited<ReturnType<typeof copyWorkspace>>;
  try {
    done = await copyWorkspace(source, store);
  } catch (e) {
    if (undo) await undo().catch(() => {});
    throw e;
  }
  if (made && to.file) {
    await mkdir(dirname(to.file), { recursive: true });
    await writeFile(to.file, (store as FileStore).toText(), { flag: "wx" });
  }
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const joined = [
    done.joined.people && n(done.joined.people, "person", "people"),
    done.joined.tags && n(done.joined.tags, "tag"),
    done.joined.trackers && n(done.joined.trackers, "tracker"),
  ].filter(Boolean);
  const there = where ? await where() : `${made ? "a new file, " : ""}${to.file}`;
  return [
    `Copied to ${there}: ${n(done.projects, "project")}, ${n(done.tasks, "task")}, ${n(done.people, "person", "people")}, ${n(done.tags, "tag")}, ${n(done.trackers, "tracker")}, ${n(done.entries, "entry", "entries")} added.`,
    ...(joined.length ? [`Joined with the ones of the same name there: ${joined.join(", ")}.`] : []),
    "The original is as it was (a copy, not a sync).",
  ].join("\n");
}

// ---------- main ----------

async function main(argv: string[]): Promise<number> {
  const json = argv.includes("--json");
  const args = argv.filter((a) => a !== "--json");
  // Global flags; an add-on's own commands before a workspace (login) take them as their own options.
  const own = !!addon?.before[args[0] ?? ""];
  const flag = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    if (!own) args.splice(i, 2);
    else if (name === "--connection") args.splice(i, 1, "--name");
    return v;
  };
  const flags: Flags = {};
  for (const f of ["--connection", "--file", ...(addon?.flags ?? [])]) flags[f] = flag(f);
  const [cmd = "help", ...rest] = args;
  const out = (s: string) => process.stdout.write(s.endsWith("\n") ? s : `${s}\n`);

  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    out(help(rest[0]));
    return 0;
  }
  if (cmd === "--version" || cmd === "-v") {
    out(VERSION);
    return 0;
  }
  const before = addon?.before[cmd];
  if (before) {
    out(await before(rest));
    return 0;
  }
  if (cmd === "open") {
    const { values, positionals } = parseArgs({
      args: rest,
      options: { new: { type: "boolean" } },
      allowPositionals: true,
    });
    const given = positionals.join(" ") || flags["--file"];
    if (!given) throw new UsageError("Give a file: kedo open ~/Documents/Family.kedo (--new to make one).");
    const file = resolve(given);
    const store: FileStore = values.new ? await createFile(file) : await openFile(file);
    const projects = (await store.listProjects()).length;
    const cfg = readConfig();
    const conn = cfg.connections.find((c) => c.file === file) ?? {
      name: nameForFile(file, cfg.connections),
      server: "",
      file,
    };
    writeConfig({
      connections: cfg.connections.some((c) => c.name === conn.name) ? cfg.connections : [...cfg.connections, conn],
      current: conn.name,
    });
    out(
      `${values.new ? "Made and now using" : "Now using"} ${describeConn(conn)}: ${projects} project${projects === 1 ? "" : "s"}.`,
    );
    return 0;
  }
  if (cmd === "connections") {
    const cfg = readConfig();
    if (!cfg.connections.length) {
      out(addon?.noConnections ?? "No connections: kedo open <file.kedo> (--new to make one).");
      return 0;
    }
    const t = (() => {
      try {
        return target(flags);
      } catch {
        return null;
      }
    })();
    const cur = t?.viaApp ? undefined : t?.conn;
    const w = Math.max(...cfg.connections.map((c) => c.name.length));
    const lines = cfg.connections.map(
      (c) =>
        `${c.name === cur?.name ? "*" : " "} ${c.name.padEnd(w)}  ${c.file ? `file  ${c.file}` : (addon?.listLine(c) ?? "")}`,
    );
    if (t?.viaApp) lines.push(`* (following the kedo app: ${t.file})`);
    out(
      json
        ? JSON.stringify(
            cfg.connections.map(({ session: _s, ...c }) => ({ ...c, current: c.name === cur?.name })),
            null,
            2,
          )
        : lines.join("\n"),
    );
    return 0;
  }
  if (cmd === "switch" || cmd === "use-connection") {
    if (!rest[0]) throw new UsageError("Give a connection: kedo switch <name>. See: kedo connections");
    const cfg = readConfig();
    if (rest.join(" ") === "app") {
      writeConfig({ ...cfg, current: undefined });
      const f = appFile();
      out(`Following the kedo app: ${f ?? "it has no file open now (then the first saved connection)"}.`);
      return 0;
    }
    const conn = findConnection(cfg, rest.join(" "));
    if (!conn) throw new UsageError(`No connection “${rest.join(" ")}”. See: kedo connections`);
    writeConfig({ ...cfg, current: conn.name });
    out(`Now using ${describeConn(conn)}.`);
    return 0;
  }
  if (cmd === "logout") {
    const cfg = readConfig();
    const conn = rest[0] ? findConnection(cfg, rest.join(" ")) : target(flags).conn;
    if (!conn) throw new UsageError(rest[0] ? `No connection “${rest.join(" ")}”.` : "Not signed in.");
    const connections = cfg.connections.filter((c) => c.name !== conn.name);
    writeConfig({
      connections,
      current: cfg.current === conn.name ? connections[0]?.name : cfg.current,
    });
    out(
      conn.file
        ? `Forgot ${describeConn(conn)} (the file stays).`
        : (addon?.loggedOut(conn, cfg.connections.length > 1) ?? `Forgot ${conn.name}.`),
    );
    return 0;
  }
  if (cmd === "mcp") {
    // Which workspace, on each call: one following the app moves with it.
    await serveMcp(async () => {
      const t = target(flags);
      return ctxFor(await storeFor(t, true), t);
    }, VERSION);
    return 0;
  }
  const t = target(flags);
  const c = await storeFor(t);
  if (cmd === "copy-to") {
    const { values, positionals } = parseArgs({
      args: rest,
      options: { into: { type: "string" } },
      allowPositionals: true,
    });
    out(await copyTo(t, c, positionals.join(" "), values.into));
    return 0;
  }
  if (cmd === "whoami") {
    if (t.file) out(`${t.file}${t.viaApp ? " (open in the kedo app)" : t.conn ? ` (${t.conn.name})` : ""}`);
    else if (addon) out(await addon.whoami(t, c, readConfig().connections.length > 1));
    return 0;
  }
  const theirs = addon?.on[cmd];
  if (theirs) {
    out(await theirs(t, c, rest, json));
    return 0;
  }
  if (cmd === "use") {
    if (!rest[0]) throw new UsageError("Give a project: kedo use <project>.");
    const p = findProject(await c.listProjects(), rest.join(" "));
    if (t.conn) saveConnection({ ...t.conn, defaultProject: p.id });
    out(`Default project: ${p.name}.`);
    return 0;
  }
  const op = OPS.find((o) => o.name === (ALIASES[cmd] ?? cmd));
  if (!op) throw new UsageError(`No command “${cmd}”. See: kedo help`);
  const raw = parseOpArgs(op, rest);
  const parsed = op.input.safeParse(raw);
  if (!parsed.success) throw new UsageError(`${z.prettifyError(parsed.error)}\nUsage: ${usageLine(op)}`);
  const r = await op.run(ctxFor(c, t), parsed.data);
  out(json ? JSON.stringify(r.data, null, 2) : r.text);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    const msg = (e as Error).message ?? String(e);
    process.stderr.write(`kedo: ${msg}\n`);
    process.exitCode =
      e instanceof UsageError || (e instanceof OpError && e.code !== "auth") ? 2 : e instanceof OpError ? 3 : 1;
  },
);
