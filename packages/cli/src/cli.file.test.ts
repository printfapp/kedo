// The built `kedo` command on .kedo files: no server needed. Opening
// and making a file, following the file the kedo app has open, the app and the
// command writing the same file (both changes kept), and the MCP server seeing
// changes made elsewhere. Run `pnpm build` first (the test script does).
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { openFile } from "@kedo/client/node";
import { afterAll, describe, expect, it } from "vitest";

const BIN = new URL("../dist/kedo.mjs", import.meta.url).pathname;
/** KEDO_CLI_BIN: test a compiled command (the one shipped in the app) instead. */
const EXE = process.env.KEDO_CLI_BIN;
const cmd = (args: string[]): [string, string[]] => (EXE ? [EXE, args] : [process.execPath, [BIN, ...args]]);
const dir = mkdtempSync(join(tmpdir(), "kedo-cli-file-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A command with its own config and "app state" (which file the kedo app has open). */
function kedoIn(name: string) {
  const env = {
    ...process.env,
    KEDO_CONFIG: join(dir, `${name}.config.json`),
    KEDO_APP_STATE: join(dir, `${name}.workspace.json`),
    KEDO_TZ: "UTC",
    KEDO_SERVER: "",
    KEDO_FILE: "",
    KEDO_CONNECTION: "",
  };
  const run = (...args: string[]) => {
    const r = spawnSync(...cmd(args), { env, encoding: "utf8" });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const appOpens = (file: string | null) => writeFileSync(env.KEDO_APP_STATE, JSON.stringify({ file }));
  return { env, run, appOpens };
}

describe("kedo on a .kedo file", () => {
  it("makes and opens a file; plans, tracks and lists in it", async () => {
    const { run } = kedoIn("a");
    const file = join(dir, "Family.kedo");
    const made = run("open", "--new", file);
    expect(made.out).toContain(`Made and now using Family (${file}): 0 projects.`);
    expect(run("ls").err).toContain("new-project");
    expect(run("new-project", "Home").out).toMatch(/^Made project “Home” \(UTC, starts /);
    expect(run("add", "Buy milk 15m", "Cook 1h >Buy milk").code).toBe(0);
    expect(run("ls").out).toMatch(/Buy milk[\s\S]*Cook/);
    expect(run("track", "feed", "120").err).toContain("add-trackers");
    expect(run("add-trackers", "baby").out).toBe("Added 💩 Poop, 🍼 Feed, 😴 Sleep, 🧷 Diaper.\n");
    expect(run("track", "feed", "120").out).toContain("Logged");
    expect(run("whoami").out.trim()).toBe(`${file} (Family)`);
    expect(run("connections").out).toContain(`* Family  file  ${file}`);
    expect(JSON.parse(run("projects", "--json").out)).toHaveLength(1);
    expect(run("open", join(dir, "nope.kedo")).code).not.toBe(0);
  });

  it("follows the file the kedo app has open, until another is picked (and again after switch app)", async () => {
    const { run, appOpens } = kedoIn("b");
    const inApp = join(dir, "InApp.kedo");
    const other = join(dir, "Other.kedo");
    expect(kedoIn("b-setup").run("open", "--new", inApp).code).toBe(0);
    expect(kedoIn("b-setup2").run("open", "--new", other).code).toBe(0);
    await (await openFile(inApp)).createProject({ name: "Plans" });
    // Nothing open, nothing picked: says how to get one.
    // (A source build falls back to the dev server; the app's command says to open a file.)
    expect(run("ls").err).toMatch(/No workspace|Not signed in/);
    appOpens(inApp);
    expect(run("whoami").out.trim()).toBe(`${inApp} (open in the kedo app)`);
    expect(run("add", "From the command 10m").code).toBe(0);
    run("open", other);
    expect(run("whoami").out.trim()).toBe(`${other} (Other)`);
    expect(run("switch", "app").out).toContain(`Following the kedo app: ${inApp}`);
    expect(run("ls").out).toContain("From the command");
    // --file wins over all of it.
    expect(run("--file", other, "whoami").out.trim()).toBe(`${other} (Other)`);
  });

  it("keeps both changes when the app and the command write the same file", async () => {
    const { run } = kedoIn("c");
    const file = join(dir, "Shared.kedo");
    run("open", "--new", file);
    const app = await openFile(file); // the app, holding the file as it was
    expect(run("add", "--project", "My plans", "Added by the command 10m").code).not.toBe(0); // no project yet
    await app.createProject({ name: "Made in the app" });
    expect(run("add", "--project", "Made in the app", "Added by the command 10m").code).toBe(0);
    // The app's copy is older now: its change runs again on the file as it is.
    await app.createProject({ name: "Also made in the app" });
    const now = await openFile(file);
    expect((await now.listProjects()).map((p) => p.name)).toEqual(["Also made in the app", "Made in the app"]);
    const p = (await now.listProjects()).find((x) => x.name === "Made in the app");
    expect((await now.loadProject(p?.id ?? "")).tasks.map((t) => t.name)).toEqual(["Added by the command"]);
  });

  it("copies the workspace into a new file, and into one that's there (same names joined)", async () => {
    const { run } = kedoIn("e");
    const from = join(dir, "Copy-from.kedo");
    run("open", "--new", from);
    run("new-project", "Garden");
    run("add", "--project", "Garden", "Weed 30m");
    run("add-trackers", "baby");
    run("track", "poop");
    const fresh = join(dir, "sub", "Copy-new.kedo");
    const made = run("copy-to", fresh);
    expect(made.out).toContain(
      `Copied to a new file, ${fresh}: 1 project, 1 task, 1 person, 0 tags, 4 trackers, 1 entry added.`,
    );
    const copy = await openFile(fresh);
    expect((await copy.listProjects()).map((p) => p.name)).toEqual(["Garden"]);
    expect((await copy.listPeople()).map((p) => p.name)).toEqual(["Me"]);
    // Into a file that's there: next to what it has; Me joined (it has no trackers); the name taken gets (2).
    const there = join(dir, "Copy-there.kedo");
    run("open", "--new", there);
    run("new-project", "Garden");
    const into = run("--file", from, "copy-to", there);
    expect(into.out).toContain("1 project, 1 task, 0 people, 0 tags, 4 trackers, 1 entry added.");
    expect(into.out).toContain("Joined with the ones of the same name there: 1 person.");
    expect((await (await openFile(there)).listProjects()).map((p) => p.name)).toEqual(["Garden", "Garden (2)"]);
    expect(run("copy-to", there).code).toBe(2); // the one in use
    expect(run("copy-to", join(dir, "notes.txt")).err).toContain("isn't a .kedo file");
  });

  it("serves MCP on the file, and sees what the app changed since", async () => {
    const { env, run } = kedoIn("d");
    const file = join(dir, "Mcp.kedo");
    run("open", "--new", file);
    const p: ChildProcessWithoutNullStreams = spawn(...cmd(["mcp", "--file", file]), { env });
    const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
    const rpc = async (id: number, method: string, params: object = {}) => {
      p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      const { value } = await lines.next();
      return JSON.parse(value as string) as { result?: Record<string, unknown> };
    };
    const text = (r: { result?: Record<string, unknown> }) =>
      ((r.result?.content ?? []) as { text: string }[])[0]?.text;
    try {
      await rpc(1, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "it", version: "0" },
      });
      expect(text(await rpc(2, "tools/call", { name: "kedo_projects", arguments: {} }))).not.toContain("Garden");
      expect(text(await rpc(5, "tools/call", { name: "kedo_new-project", arguments: { name: "Shed" } }))).toContain(
        "Made project “Shed”",
      );
      const app = await openFile(file);
      await app.createProject({ name: "Garden" });
      expect(text(await rpc(3, "tools/call", { name: "kedo_projects", arguments: {} }))).toContain("Garden");
      const added = await rpc(4, "tools/call", {
        name: "kedo_add",
        arguments: { project: "Garden", lines: ["Weed 30m"] },
      });
      expect(text(added)).toContain("Weed");
      await app.refresh();
      const g = (await app.listProjects())[0];
      expect((await app.loadProject(g?.id ?? "")).tasks.map((t) => t.name)).toEqual(["Weed"]);
    } finally {
      p.kill();
    }
  });
});
