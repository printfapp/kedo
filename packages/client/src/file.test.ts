// FileStore: the KedoStore contract (in memory and on disk), and what only a
// file does: writing safely, a .bak of the file as it was, reopening, refusing
// files that aren't kedo's or are newer.
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schema } from "@kedo/core";
import { afterAll, describe, expect, it } from "vitest";
import { FileStore, newWorkspace, parseWorkspace } from "./file";
import { createFile, lockPath, openFile } from "./node";
import { storeContract } from "./store.contract";

const dirs: string[] = [];
const tempDir = async () => {
  const d = await mkdtemp(join(tmpdir(), "kedo-file-"));
  dirs.push(d);
  return d;
};
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

storeContract("FileStore in memory", async () => ({ store: new FileStore() }));

// On disk: every change is written, and reopening the file gives the same workspace.
storeContract("FileStore on disk", async () => {
  const path = join(await tempDir(), "Test.kedo");
  const store = await createFile(path);
  return {
    store,
    close: async () => {
      await store.flush();
      const again = await openFile(path);
      expect(again.toText()).toBe(store.toText());
    },
  };
});

describe("a .kedo file", () => {
  it("is written safely: no temporary files left, the file as it was kept as .bak", async () => {
    const dir = await tempDir();
    const path = join(dir, "Family.kedo");
    const first = await createFile(path);
    const created = await readFile(path, "utf8");
    await first.createProject({ name: "Home move" });

    const reopened = await openFile(path);
    expect((await reopened.listProjects()).map((p) => p.name)).toEqual(["Home move"]);
    const before = await readFile(path, "utf8");
    await reopened.createProject({ name: "Garden" });
    await reopened.createProject({ name: "Trip" });

    expect((await readdir(dir)).sort()).toEqual(["Family.kedo", "Family.kedo.bak"]);
    // .bak: the file as this session found it (not each earlier write).
    expect(await readFile(`${path}.bak`, "utf8")).toBe(before);
    expect(before).not.toBe(created);
    expect(JSON.parse(await readFile(path, "utf8")).projects.map((p: { name: string }) => p.name)).toEqual([
      "Home move",
      "Garden",
      "Trip",
    ]);
  });

  it("won't replace a file on create, and says when there's none to open", async () => {
    const path = join(await tempDir(), "x.kedo");
    await createFile(path);
    await expect(createFile(path)).rejects.toMatchObject({ status: 400 });
    await expect(openFile(join(await tempDir(), "missing.kedo"))).rejects.toMatchObject({ status: 404 });
  });

  it("refuses what isn't a kedo workspace, or comes from a newer kedo", async () => {
    expect(() => parseWorkspace("not json")).toThrow(/isn't a kedo file/);
    expect(() => parseWorkspace('{"kedo":"plan"}')).toThrow(/isn't a kedo workspace/);
    expect(() => parseWorkspace(`{"kedo":"workspace","version":${schema.FILE_VERSION + 1}}`)).toThrow(/newer kedo/);
    const path = join(await tempDir(), "bad.kedo");
    await writeFile(path, "{}");
    await expect(openFile(path)).rejects.toMatchObject({ status: 400 });
  });

  it("fills in what an older file lacks", () => {
    const doc = parseWorkspace(
      JSON.stringify({
        kedo: "workspace",
        version: 1,
        projects: [],
        tasks: [{ id: "t1", projectId: "p1", name: "Old", sort: "a0" }],
      }),
    );
    expect(doc.tasks[0]).toMatchObject({ name: "Old", kind: "task", mode: "auto", checklist: [], skipDates: [] });
    expect(doc.trackers).toEqual([]);
  });

  it("keeps a change in memory when the write fails, and says so", async () => {
    let fail = true;
    const store = new FileStore(newWorkspace(), {
      write: async () => {
        if (fail) throw new Error("disk full");
      },
    });
    await expect(store.createProject({ name: "A" })).rejects.toThrow("disk full");
    expect((await store.listProjects()).map((p) => p.name)).toEqual(["A"]);
    fail = false;
    await store.createProject({ name: "B" }); // the next write carries both
    expect(JSON.parse(store.toText()).projects).toHaveLength(2);
  });

  it("has no calendar feed (no address a calendar can reach)", async () => {
    const store = new FileStore();
    const p = await store.createProject({ name: "P" });
    await expect(store.setCalendarLink(p.id, { token: "x" })).rejects.toMatchObject({ status: 400 });
    expect(() => store.calendarUrl("x")).toThrow(/no calendar feed/);
  });

  it("tells a project's subscribers what changed, and when the file was reloaded", async () => {
    let elsewhere: string | null = null;
    const store = new FileStore(newWorkspace(), { write: async () => {}, changed: async () => elsewhere });
    const p = await store.createProject({ name: "P" });
    const q = await store.createProject({ name: "Q" });
    const seen: string[] = [];
    const off = await store.subscribeProject(p.id, (e) => seen.push(`${e.collection}:${e.action}`));
    const t = await store.createTask(p.id, { name: "T", sort: "a0" });
    await store.createTask(q.id, { name: "elsewhere", sort: "a0" });
    await store.createLog({ taskId: t.id, personId: null, startedAt: 10 });
    elsewhere = store.toText();
    await store.refresh();
    elsewhere = null;
    await off();
    await store.deleteTask(t.id);
    expect(seen).toEqual(["tasks:create", "entries:create", "tasks:reload"]);
  });
});

describe("two writers, one file (the app and the kedo command)", () => {
  const twoOn = async () => {
    const path = join(await tempDir(), "Shared.kedo");
    await createFile(path);
    return { path, app: await openFile(path), cli: await openFile(path) };
  };
  const names = async (path: string) => (await (await openFile(path)).listProjects()).map((p) => p.name).sort();

  it("keeps both changes: the later writer takes the file and runs its change again", async () => {
    const { path, app, cli } = await twoOn();
    await app.createProject({ name: "From the app" });
    const p = await cli.createProject({ name: "From the command" }); // its copy was older
    expect(await names(path)).toEqual(["From the app", "From the command"]);
    // What it returned is what's in the file (the change ran again: a new id).
    expect((await (await openFile(path)).listProjects()).some((x) => x.id === p.id)).toBe(true);
    // The app takes the change made elsewhere when it looks.
    await app.refresh();
    expect((await app.listProjects()).map((x) => x.name).sort()).toEqual(["From the app", "From the command"]);
  });

  it("tells the caller when its change no longer applies (what it needed was deleted elsewhere)", async () => {
    const { path, app, cli } = await twoOn();
    const p = await app.createProject({ name: "P" });
    await cli.refresh();
    await app.deleteProject(p.id);
    await expect(cli.createTask(p.id, { name: "T", sort: "a0" })).rejects.toMatchObject({ status: 400 });
    expect(await names(path)).toEqual([]);
    expect((await cli.listProjects()).length).toBe(0);
  });

  it("an MCP server reads changes made elsewhere before each read", async () => {
    const { path, app } = await twoOn();
    const mcp = await openFile(path, { checkOnRead: true });
    await app.createProject({ name: "New in the app" });
    expect((await mcp.listProjects()).map((x) => x.name)).toEqual(["New in the app"]);
  });

  it("waits for a lock in use, and takes away one left behind", async () => {
    const { path, app } = await twoOn();
    const lock = lockPath(path);
    await writeFile(lock, "1\n");
    const old = new Date(Date.now() - 60_000);
    await utimes(lock, old, old); // a writer that died 1 min ago
    await app.createProject({ name: "A" });
    expect((await readdir(join(path, ".."))).includes(lock.split("/").pop() ?? "")).toBe(false);
    // A live lock: the write waits until it's gone.
    await writeFile(lock, "2\n");
    const writing = app.createProject({ name: "B" });
    await new Promise((r) => setTimeout(r, 100));
    expect(await names(path)).toEqual(["A"]);
    await rm(lock);
    await writing;
    expect(await names(path)).toEqual(["A", "B"]);
  });
});
