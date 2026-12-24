// What every KedoStore does, on a server or in a .kedo file: one suite, run by
// file.test.ts (always) and by a server's client's tests (against a server, when
// KEDO_IT_URL is set). Each test opens a new, empty workspace: "Me", no
// trackers (`baby` adds the Baby set: Poop, Feed, Sleep, Diaper).
import {
  allDays,
  dayOn,
  diffPlan,
  parsePlan,
  projectToPlan,
  routineUpkeep,
  storeDay,
  stringifyPlan,
  zonedEpoch,
} from "@kedo/core";
import { describe, expect, it } from "vitest";
import { FileStore } from "./file";
import { addTrackerSet, copyWorkspace, type KedoStore, newId, TRACKER_SETS, type WorkspaceRecords } from "./index";

/** The Baby set added; its Poop (a moment) and Feed (either, ml). */
async function baby(c: KedoStore) {
  await addTrackerSet(c, "baby");
  const all = await c.listTrackers();
  const poop = all.find((t) => t.name === "Poop");
  const feed = all.find((t) => t.name === "Feed");
  if (!poop || !feed) throw new Error("no Baby set");
  return { poop, feed };
}

export type OpenStore = () => Promise<{ store: KedoStore; close?: () => Promise<void> }>;

export function storeContract(label: string, open: OpenStore, opts: { skip?: boolean } = {}) {
  /** Runs `body` on a new workspace, then closes it. */
  const fresh = async (body: (c: KedoStore) => Promise<void>) => {
    const { store, close } = await open();
    try {
      await body(store);
    } finally {
      await close?.();
    }
  };

  describe.skipIf(!!opts.skip)(`${label}: the KedoStore contract`, () => {
    it("starts with “Me” and no trackers", () =>
      fresh(async (c) => {
        const people = await c.listPeople();
        expect(people).toHaveLength(1);
        expect(people[0]).toMatchObject({ name: "Me", isSelf: true });
        expect(await c.listTrackers()).toEqual([]);
        expect(await c.listProjects()).toEqual([]);
      }));

    it("adds a ready-made set of trackers, after the ones there, keeping those of the same name", () =>
      fresh(async (c) => {
        const mine = await c.createTracker({ name: "water", icon: "🥤", kind: "moment", sort: 5 });
        const added = await addTrackerSet(c, "health");
        expect(added.map((t) => t.name)).toEqual(["Medicine", "Weight", "Mood"]);
        expect((await c.listTrackers()).map((t) => [t.name, t.kind, t.unit])).toEqual([
          ["water", "moment", ""],
          ["Medicine", "moment", ""],
          ["Weight", "moment", "kg"],
          ["Mood", "moment", ""],
        ]);
        expect((await c.listTrackers()).find((t) => t.id === mine.id)?.icon).toBe("🥤");
        expect(await addTrackerSet(c, "health")).toEqual([]);
        for (const set of TRACKER_SETS) await addTrackerSet(c, set.id);
        expect(await c.listTrackers()).toHaveLength(TRACKER_SETS.flatMap((x) => x.trackers).length);
      }));

    it("creates, lists (by name), renames projects", () =>
      fresh(async (c) => {
        const p = await c.createProject({ name: "Weekend chores", timezone: "Asia/Shanghai" });
        expect(p).toMatchObject({
          name: "Weekend chores",
          timezone: "Asia/Shanghai",
          defaultMode: "auto",
          archived: false,
        });
        await c.createProject({ name: "Garden" });
        expect((await c.listProjects()).map((x) => x.name)).toEqual(["Garden", "Weekend chores"]);
        expect(await c.renameProject(p.id, "Chores")).toMatchObject({ name: "Chores" });
        expect(await c.updateProject(p.id, { startAt: 29_000_000 })).toMatchObject({ startAt: 29_000_000 });
      }));

    it("creates tasks and links, writes times in a batch, loads the project", () =>
      fresh(async (c) => {
        const projectId = (await c.createProject({ name: "P", startAt: 29_000_000 })).id;
        const [me] = await c.listPeople();
        const tag = await c.createTag("chores");

        const parent = await c.createTask(projectId, { name: "Clean house", sort: "a0" });
        const sweep = await c.createTask(projectId, {
          name: "Sweep",
          sort: "a0",
          parentId: parent.id,
          durationMin: 30,
          assigneeId: me?.id ?? null,
          tagIds: [tag.id],
        });
        const mop = await c.createTask(projectId, { name: "Mop", sort: "a1", parentId: parent.id, durationMin: 20 });
        const dep = await c.createDep(projectId, { predId: sweep.id, succId: mop.id, type: "FS", lagMin: 5 });
        expect(dep).toMatchObject({ predId: sweep.id, succId: mop.id, type: "FS", lagMin: 5 });
        await expect(
          c.createDep(projectId, { predId: sweep.id, succId: mop.id, type: "SS", lagMin: 0 }),
        ).rejects.toMatchObject({ status: 400 });

        await c.writeTimes([
          { id: sweep.id, start: 29_000_000, end: 29_000_030 },
          { id: mop.id, start: 29_000_035, end: 29_000_055 },
        ]);
        const data = await c.loadProject(projectId);
        expect(data.project.startAt).toBe(29_000_000);
        expect(data.tasks.map((t) => t.name)).toEqual(["Clean house", "Sweep", "Mop"]);
        expect(data.tasks.find((t) => t.id === sweep.id)).toMatchObject({
          parentId: parent.id,
          assigneeId: me?.id,
          assigneeIds: [me?.id],
          tagIds: [tag.id],
          kind: "task",
          mode: "auto",
          start: 29_000_000,
          end: 29_000_030,
          notes: "",
          doneAt: null,
          checklist: [],
          planAmount: null,
        });
        expect(data.deps).toHaveLength(1);

        const updated = await c.updateTask(mop.id, { mode: "manual", pinnedStart: 29_000_100, name: "Mop floor" });
        expect(updated).toMatchObject({ mode: "manual", pinnedStart: 29_000_100, name: "Mop floor" });
        const cleared = await c.updateTask(mop.id, { pinnedStart: null, parentId: null });
        expect(cleared).toMatchObject({ pinnedStart: null, parentId: null });

        expect(await c.updateDep(dep.id, { type: "SS", lagMin: -10 })).toMatchObject({ type: "SS", lagMin: -10 });
        await c.deleteDep(dep.id);
        await c.deleteTask(parent.id); // takes Sweep with it
        expect((await c.loadProject(projectId)).tasks.map((t) => t.name)).toEqual(["Mop floor"]);
        await expect(c.updateTask(sweep.id, { name: "gone" })).rejects.toMatchObject({ status: 404 });
      }));

    it("keeps keys unique within a project", () =>
      fresh(async (c) => {
        const p = await c.createProject({ name: "P" });
        const q = await c.createProject({ name: "Q" });
        await c.createTask(p.id, { name: "A", sort: "b0", key: "same" });
        await expect(c.createTask(p.id, { name: "B", sort: "b1", key: "same" })).rejects.toMatchObject({ status: 400 });
        const b = await c.createTask(p.id, { name: "B", sort: "b1" });
        await expect(c.updateTask(b.id, { key: "same" })).rejects.toMatchObject({ status: 400 });
        // A task keeps its own key through other changes.
        const a = (await c.loadProject(p.id)).tasks.find((t) => t.key === "same");
        expect(await c.updateTask(a?.id ?? "", { name: "A2", key: "same" })).toMatchObject({ name: "A2", key: "same" });
        await c.createTask(q.id, { name: "A", sort: "b0", key: "same" }); // another project: fine
        await c.setTaskKeys(new Map([[b.id, "other"]]));
        expect((await c.loadProject(p.id)).tasks.map((t) => t.key)).toEqual(["same", "other"]);
      }));

    it("deletes a task with its subtasks, links and entries; a project with everything in it", () =>
      fresh(async (c) => {
        const p = await c.createProject({ name: "P" });
        const top = await c.createTask(p.id, { name: "Top", sort: "a0" });
        const child = await c.createTask(p.id, { name: "Child", sort: "a0", parentId: top.id });
        const other = await c.createTask(p.id, { name: "Other", sort: "a1" });
        await c.createDep(p.id, { predId: child.id, succId: other.id, type: "FS", lagMin: 0 });
        await c.createLog({ taskId: child.id, personId: null, startedAt: 100, endedAt: 130 });
        const { feed } = await baby(c);
        const amount = await c.createEntry({
          taskId: other.id,
          trackerId: feed.id,
          at: 200,
          amount: 50,
          unit: "ml",
        });
        await c.deleteTasks([top.id]);
        const d = await c.loadProject(p.id);
        expect([d.tasks.map((t) => t.name), d.deps, d.logs]).toEqual([["Other"], [], []]);
        expect(d.amounts?.map((e) => e.id)).toEqual([amount.id]);

        await c.deleteProject(p.id);
        expect(await c.listProjects()).toEqual([]);
        expect(await c.listEntries({ from: 0 })).toEqual([]);
        await expect(c.loadProject(p.id)).rejects.toMatchObject({ status: 404 });
      }));

    it("runs one timer per person and loads logs with the project", () =>
      fresh(async (c) => {
        const me = (await c.listPeople())[0]?.id ?? null;
        const p = await c.createProject({ name: "Logs" });
        const t1 = await c.createTask(p.id, { name: "One", sort: "a0" });
        const t2 = await c.createTask(p.id, { name: "Two", sort: "a1" });

        const l1 = await c.startTimer(t1.id, me, 1000);
        expect(l1).toMatchObject({ taskId: t1.id, personId: me, startedAt: 1000, endedAt: null });
        expect((await c.listRunning()).map((r) => r.taskName)).toEqual(["One"]);

        // Starting another timer stops the first one at the same minute.
        await c.startTimer(t2.id, me, 1030);
        const running = await c.listRunning();
        expect(running.map((r) => [r.taskName, r.projectId])).toEqual([["Two", p.id]]);

        const data = await c.loadProject(p.id);
        expect(data.logs.map((l) => [l.taskId, l.startedAt, l.endedAt])).toEqual([
          [t1.id, 1000, 1030],
          [t2.id, 1030, null],
        ]);

        await c.updateLog(running[0]?.log.id ?? "", { endedAt: 1045, note: "done" });
        expect(await c.listRunning()).toEqual([]);
        await c.applyPatches([{ id: t1.id, patch: { durationMin: 45 } }], [{ id: l1.id, patch: { startedAt: 990 } }]);
        expect((await c.loadProject(p.id)).logs[0]).toMatchObject({ startedAt: 990, endedAt: 1030 });

        // Cross-project load for reports: every project's tasks and logs.
        const q = await c.createProject({ name: "Other" });
        await c.createTask(q.id, { name: "Three", sort: "a0" });
        const all = await c.loadAll();
        expect(all.projects.map((x) => x.name)).toEqual(["Logs", "Other"]);
        expect(all.tasks.map((x) => x.name).sort()).toEqual(["One", "Three", "Two"]);
        expect(all.logs).toHaveLength(2);
        await c.deleteLog(l1.id);
        expect((await c.loadAll()).logs).toHaveLength(1);
      }));

    it("logs a task's time as its span tracker (one entry); an amount recorded on Done is no timer", () =>
      fresh(async (c) => {
        const me = (await c.listPeople())[0]?.id ?? null;
        const { poop, feed } = await baby(c); // Poop: a moment; Feed: either
        const p = await c.createProject({ name: "Baby" });
        const fed = await c.createTask(p.id, {
          name: "Feed",
          sort: "a0",
          trackerId: feed.id,
          planAmount: 120,
          planUnit: "ml",
        });
        const water = await c.createTask(p.id, { name: "Water", sort: "a1", planAmount: 2, planUnit: "L" });
        const potty = await c.createTask(p.id, { name: "Potty", sort: "a2", trackerId: poop.id });

        // Done with an amount and no tracker: an entry on the task with no end, which isn't a timer.
        const drunk = await c.createEntry({ taskId: water.id, at: 900, amount: 2, unit: "L" });
        expect(drunk.running).toBe(false);
        expect(await c.listRunning()).toEqual([]);

        // A timer on a task whose tracker records spans is that tracker's entry too.
        const l = await c.startTimer(fed.id, me, 1000);
        expect(l).toMatchObject({ trackerId: feed.id, endedAt: null });
        expect((await c.listRunning()).map((r) => r.taskName)).toEqual(["Feed"]);
        await c.updateLog(l.id, { endedAt: 1020 });
        await c.updateEntry(l.id, { amount: 110, unit: "ml" });
        expect(await c.listRunning()).toEqual([]);
        const d = await c.loadProject(p.id);
        expect(d.logs.map((x) => [x.id, x.startedAt, x.endedAt])).toEqual([[l.id, 1000, 1020]]);
        expect((await c.listEntries({ trackerId: feed.id })).map((e) => [e.id, e.taskId, e.amount, e.running])).toEqual(
          [[l.id, fed.id, 110, false]],
        );

        // A moment tracker doesn't take the timer, and "Log time" follows the same rule.
        expect((await c.startTimer(potty.id, me, 1100)).trackerId).toBeNull();
        expect((await c.createLog({ taskId: fed.id, personId: me, startedAt: 1200, endedAt: 1215 })).trackerId).toBe(
          feed.id,
        );
      }));

    it("keeps tracker entries: ranges, amounts, a deleted tracker's entries stay", () =>
      fresh(async (c) => {
        const { poop, feed } = await baby(c);
        const a = await c.createEntry({ trackerId: poop.id, at: 1000, values: { consistency: "soft" } });
        const b = await c.createEntry({ trackerId: feed.id, at: 1100, amount: 120, unit: "ml" });
        const nap = await c.createTracker({ name: "Nap", icon: "😴", kind: "span", sort: 10 });
        const s = await c.createEntry({ trackerId: nap.id, at: 900, end: 1050 });
        await expect(c.createTracker({ name: "Nap" })).rejects.toMatchObject({ status: 400 });

        expect(a).toMatchObject({ amount: null, unit: "", values: { consistency: "soft" }, end: null, note: "" });
        expect(b).toMatchObject({ amount: 120, unit: "ml" });
        // From 1000: the span that ends after it counts; before 1100: b doesn't.
        expect((await c.listEntries({ from: 1000, to: 1100 })).map((e) => e.id)).toEqual([s.id, a.id]);
        expect((await c.listEntries({ trackerId: feed.id })).map((e) => e.id)).toEqual([b.id]);

        // No amount any more: its unit goes too.
        expect(await c.updateEntry(b.id, { amount: null })).toMatchObject({ amount: null, unit: "" });
        expect(await c.updateTracker(nap.id, { name: "Naps", unit: "" })).toMatchObject({ name: "Naps" });
        expect((await c.listTrackers()).map((t) => t.name)).toEqual(["Poop", "Feed", "Sleep", "Diaper", "Naps"]);

        await c.deleteTracker(nap.id);
        const kept = (await c.listEntries({ from: 0 })).find((e) => e.id === s.id);
        expect(kept).toMatchObject({ trackerId: null, at: 900, end: 1050 });
        await c.deleteEntry(a.id);
        expect((await c.listEntries({ from: 0 })).map((e) => e.id)).toEqual([s.id, b.id]);
      }));

    it("keeps reminders: a task's minutes before (0: at the start), a tracker's after the last one", () =>
      fresh(async (c) => {
        const p = await c.createProject({ name: "P" });
        const t = await c.createTask(p.id, { name: "Dentist", sort: "a0", remindMin: 15 });
        expect(t.remindMin).toBe(15);
        expect(await c.updateTask(t.id, { remindMin: 0 })).toMatchObject({ remindMin: 0 });
        expect(await c.updateTask(t.id, { remindMin: null })).toMatchObject({ remindMin: null });
        expect((await c.createTask(p.id, { name: "Other", sort: "a1" })).remindMin).toBeNull();
        const { feed } = await baby(c);
        expect(feed.remindAfterMin).toBeNull();
        expect(await c.updateTracker(feed.id, { remindAfterMin: 180 })).toMatchObject({ remindAfterMin: 180 });
        expect((await c.listTrackers()).find((x) => x.id === feed.id)?.remindAfterMin).toBe(180);
      }));

    it("plans an amount on a task, and clears it", () =>
      fresh(async (c) => {
        const p = await c.createProject({ name: "P" });
        const { feed } = await baby(c);
        const t = await c.createTask(p.id, {
          name: "Bottle",
          sort: "a0",
          planAmount: 200,
          planUnit: "ml",
          trackerId: feed.id,
        });
        expect(t).toMatchObject({ planAmount: 200, planUnit: "ml", trackerId: feed.id });
        expect(await c.updateTask(t.id, { planAmount: null })).toMatchObject({ planAmount: null, planUnit: "" });
      }));

    it("keeps tag names unique, merges and deletes tags (off every task)", () =>
      fresh(async (c) => {
        const p = await c.createProject({ name: "P" });
        const home = await c.createTag("home");
        const house = await c.createTag("house", "#ff0000");
        await expect(c.createTag("home")).rejects.toMatchObject({ status: 400 });
        await expect(c.updateTag(house.id, { name: "home" })).rejects.toMatchObject({ status: 400 });
        const t = await c.createTask(p.id, { name: "T", sort: "a0", tagIds: [home.id, house.id] });
        await c.mergeTag(house.id, home.id);
        expect((await c.listTags()).map((x) => x.name)).toEqual(["home"]);
        expect((await c.loadProject(p.id)).tasks.find((x) => x.id === t.id)?.tagIds).toEqual([home.id]);
        await c.deleteTag(home.id);
        expect((await c.loadProject(p.id)).tasks.find((x) => x.id === t.id)?.tagIds).toEqual([]);
      }));

    it("adds and changes people (Me first, then by name)", () =>
      fresh(async (c) => {
        const z = await c.createPerson("Zoe", "#112233");
        await c.createPerson("Alex", "#445566");
        expect((await c.listPeople()).map((x) => x.name)).toEqual(["Me", "Alex", "Zoe"]);
        expect(await c.updatePerson(z.id, { name: "Zed" })).toMatchObject({ name: "Zed", color: "#112233" });
      }));

    it("imports a plan, re-imports changes, and exports it back", () =>
      fresh(async (c) => {
        const keys = (n: number) => Array.from({ length: n }, (_, i) => `a${i}`);
        const YAML = `kedo: 1
project: Imported
start: 2026-12-12 09:00
timezone: Asia/Shanghai
tasks:
  - id: clean
    name: Clean house
    tasks:
      - { id: sweep, name: Sweep, dur: 30m, who: Me, tags: [chores] }
      - { id: mop, name: Mop, dur: 20m, who: Alex, tags: [chores], after: sweep }
  - { id: read, name: Read, dur: 1h, at: "10:00" }
`;
        const parse = (text: string) => {
          const { doc, issues } = parsePlan(text);
          if (!doc) throw new Error(JSON.stringify(issues));
          return doc;
        };
        const snap = async (projectId: string) => {
          const d = await c.loadProject(projectId);
          return { ...d, people: await c.listPeople(), tags: await c.listTags() };
        };
        const p = await c.createProject({ name: "x" });
        const empty = { project: p, tasks: [], deps: [], people: await c.listPeople(), tags: await c.listTags() };
        const first = diffPlan(parse(YAML), empty, keys);
        expect(first.newPeople).toEqual(["Alex"]); // "Me" exists already
        await c.applyImport(p.id, first, { deleteMissing: true, personColor: () => "#888888" });

        let s = await snap(p.id);
        expect(s.project.name).toBe("Imported");
        expect(s.tasks.map((t) => t.key).sort()).toEqual(["clean", "mop", "read", "sweep"]);
        const id = (k: string) => s.tasks.find((t) => t.key === k)?.id;
        expect(s.tasks.find((t) => t.key === "mop")?.parentId).toBe(id("clean"));
        expect(s.deps.map((d) => [d.predId, d.succId])).toEqual([[id("sweep"), id("mop")]]);
        expect(diffPlan(parse(YAML), s, keys).empty).toBe(true);

        // Edit: Mop 25m and SS, Read removed, Nap added.
        const edited = YAML.replace("dur: 20m", "dur: 25m")
          .replace("after: sweep", "after: ss:sweep")
          .replace(
            '  - { id: read, name: Read, dur: 1h, at: "10:00" }\n',
            "  - { id: nap, name: Nap, dur: 1h, after: mop }\n",
          );
        const second = diffPlan(parse(edited), s, keys);
        const r = await c.applyImport(p.id, second, { deleteMissing: true, personColor: () => "#888888" });
        expect(r).toEqual({ created: 1, updated: 1, deleted: 1 });
        s = await snap(p.id);
        expect(s.tasks.map((t) => t.key).sort()).toEqual(["clean", "mop", "nap", "sweep"]);
        expect(s.deps.map((d) => d.type).sort()).toEqual(["FS", "SS"]);
        expect(stringifyPlan(projectToPlan(s).doc)).toBe(stringifyPlan(parse(edited)));
      }));

    it("saves routine fields, a stored day with its parts, and the feed rule", () =>
      fresh(async (c) => {
        const tz = "Asia/Shanghai";
        const p = await c.createProject({ name: "Routines", timezone: tz });
        const r = await c.createTask(p.id, {
          name: "Breakfast",
          sort: "a0",
          mode: "manual",
          durationMin: 60,
          pinnedStart: zonedEpoch(2026, 12, 9, 9, 0, tz),
          repeat: "daily",
          skipDates: ["2026-12-11"],
          repeatUntil: "2026-12-31",
          checklist: [{ text: "Dishes", done: false }],
        });
        await c.createTask(p.id, { name: "Buy", sort: "a0", parentId: r.id, durationMin: 30 });
        const poop = await c.createTask(p.id, { name: "Poop", sort: "a1", mode: "manual", anytime: true });
        expect([r.repeat, r.skipDates, r.repeatUntil, poop.anytime]).toEqual([
          "daily",
          ["2026-12-11"],
          "2026-12-31",
          true,
        ]);

        let data = await c.loadProject(p.id);
        // Store the 10th (as touching it would), then mark it done.
        const day = dayOn(data.tasks, data.deps, r.id, "2026-12-10", tz);
        if (!day) throw new Error("no day");
        const saved = storeDay(day, newId);
        await c.createRecords(p.id, saved.tasks, saved.deps);
        await c.updateTask(saved.tasks[0]?.id ?? "", { doneAt: zonedEpoch(2026, 12, 10, 10, 0, tz) });
        await c.writeRoutineFields(routineUpkeep((await c.loadProject(p.id)).tasks, tz));

        data = await c.loadProject(p.id);
        const stored = data.tasks.filter((t) => t.occurrenceOf === r.id);
        expect(stored.map((t) => [t.name, t.occursOn])).toEqual([["Breakfast", "2026-12-10"]]);
        expect(data.tasks.find((t) => t.parentId === stored[0]?.id)?.name).toBe("Buy");
        expect(data.tasks.find((t) => t.id === r.id)).toMatchObject({
          icsRrule: "FREQ=DAILY;UNTIL=20261231T235959",
          icsDtstart: "20261209T090000",
        });
        const days = allDays(
          data.tasks,
          data.deps,
          zonedEpoch(2026, 12, 9, 0, 0, tz),
          zonedEpoch(2026, 12, 13, 0, 0, tz),
          tz,
        );
        expect(days.map((d) => [d.date, d.stored, d.root.doneAt != null])).toEqual([
          ["2026-12-09", false, false],
          ["2026-12-10", true, true],
          ["2026-12-12", false, false],
        ]);

        // Deleting the routine takes its stored day (and that day's parts) with it.
        await c.deleteTask(r.id);
        expect((await c.loadProject(p.id)).tasks.map((t) => t.name)).toEqual(["Poop"]);
      }));

    it("copies a workspace into another: everything, next to what's there, the same names joined", () =>
      fresh(async (a) => {
        await fill(a);
        const { store: b, close } = await open();
        try {
          const old = await b.createProject({ name: "Home" });
          await b.createTask(old.id, { name: "Already here", sort: "a0" });
          await b.createTag("errands", "#111111");
          await addTrackerSet(b, "baby");
          const summary = await copyWorkspace(a, b);
          expect(summary).toMatchObject({
            projects: 2,
            people: 1, // Alex (Me is joined)
            tags: 1, // #cooking (#errands is joined)
            trackers: 1, // Nap (the Baby set is joined)
            joined: { people: 1, tags: 1, trackers: 4 },
          });
          const there = shape(await b.readAll());
          expect(there.projects).toEqual(["Home", "Home (2)", "Old"]);
          expect(there.people).toEqual(["Alex", "Me"]);
          expect(there.tags).toEqual(["cooking", "errands"]);
          expect(there.trackers).toEqual(["Diaper", "Feed", "Nap", "Poop", "Sleep"]);
          const mine = shape(await a.readAll());
          // The copy is what was there, every reference followed (names stand for ids).
          for (const k of ["tasks", "dependencies", "entries"] as const)
            expect(there[k].filter((x) => !x.startsWith("Home/Already"))).toEqual(
              mine[k].map((x) => x.replace(/Home\//g, "Home (2)/")),
            );
          // Copying again: a second copy, no clash.
          await copyWorkspace(a, b);
          expect(shape(await b.readAll()).projects).toEqual(["Home", "Home (2)", "Home (3)", "Old", "Old (2)"]);
          // And back into a new file: the same again.
          const file = new FileStore();
          await copyWorkspace(a, file);
          expect(shape(await file.readAll())).toEqual(mine);
          // The original is as it was.
          expect(shape(await a.readAll())).toEqual(mine);
        } finally {
          await close?.();
        }
      }));
  });
}

/** A workspace with one of everything: subtasks, a routine and a stored day, links, people, tags, trackers, entries. */
async function fill(c: KedoStore): Promise<void> {
  const tz = "Asia/Shanghai";
  const me = (await c.listPeople())[0]?.id ?? null;
  const alex = await c.createPerson("Alex", "#ff0000");
  const cooking = await c.createTag("cooking", "#00ff00");
  const errands = await c.createTag("errands", "#0000ff");
  const { poop } = await baby(c);
  const nap = await c.createTracker({ name: "Nap", kind: "span", icon: "😴" });
  const p = await c.createProject({ name: "Home", timezone: tz, startAt: zonedEpoch(2026, 12, 9, 7, 0, tz) });
  const shop = await c.createTask(p.id, { name: "Shop", sort: "a0", durationMin: 30, tagIds: [errands.id] });
  await c.createTask(p.id, { name: "Milk", sort: "a0", parentId: shop.id, assigneeIds: [alex.id, me ?? ""] });
  const cook = await c.createTask(p.id, { name: "Cook", sort: "a1", tagIds: [cooking.id], trackerId: nap.id });
  await c.createDep(p.id, { predId: shop.id, succId: cook.id, type: "FS", lagMin: 10 });
  const r = await c.createTask(p.id, {
    name: "Wake",
    sort: "a2",
    mode: "manual",
    pinnedStart: zonedEpoch(2026, 12, 9, 7, 0, tz),
    repeat: "daily",
    checklist: [{ text: "Stretch", done: false }],
  });
  await c.createTask(p.id, { name: "Stretch", sort: "a0", parentId: r.id, durationMin: 10 });
  const data = await c.loadProject(p.id);
  const day = dayOn(data.tasks, data.deps, r.id, "2026-12-10", tz);
  if (!day) throw new Error("no day");
  const saved = storeDay(day, newId);
  await c.createRecords(p.id, saved.tasks, saved.deps);
  await c.createLog({ taskId: shop.id, personId: alex.id, startedAt: 1000, endedAt: 1030, note: "done" });
  await c.createEntry({ trackerId: poop.id, at: 2000, personId: me, values: { consistency: "soft" } });
  await c.createEntry({ trackerId: nap.id, at: 2100, end: 2160 });
  const old = await c.createProject({ name: "Old" });
  await c.createTask(old.id, { name: "Later", sort: "a0" });
}

/** A workspace with names for ids, sorted: what a copy must keep. */
function shape(w: WorkspaceRecords) {
  const name = (list: { id: string; name: string }[], id: string | null | undefined) =>
    id ? (list.find((x) => x.id === id)?.name ?? "?") : "";
  const task = (id: string | null) => {
    const t = w.tasks.find((x) => x.id === id);
    return t ? `${name(w.projects, t.projectId)}/${t.name}${t.occursOn ? `@${t.occursOn}` : ""}` : "";
  };
  const sorted = (xs: string[]) => [...xs].sort();
  return {
    projects: sorted(w.projects.map((p) => p.name)),
    people: sorted(w.people.map((p) => p.name)),
    tags: sorted(w.tags.map((t) => t.name)),
    trackers: sorted(w.trackers.map((t) => t.name)),
    tasks: sorted(
      w.tasks.map((t) =>
        [
          task(t.id),
          `parent ${task(t.parentId)}`,
          `of ${task(t.occurrenceOf)}`,
          t.assigneeIds.map((x) => name(w.people, x)).join(","),
          t.tagIds.map((x) => name(w.tags, x)).join(","),
          name(w.trackers, t.trackerId),
          t.durationMin,
          t.pinnedStart,
          t.repeat,
          JSON.stringify(t.checklist),
        ].join(" | "),
      ),
    ),
    dependencies: sorted(w.dependencies.map((d) => `${task(d.predId)} → ${task(d.succId)} ${d.type} ${d.lagMin}`)),
    entries: sorted(
      w.entries.map((e) =>
        [
          task(e.taskId),
          name(w.trackers, e.trackerId),
          name(w.people, e.personId),
          e.at,
          e.end,
          JSON.stringify(e.values),
          e.note,
        ].join(" | "),
      ),
    ),
  };
}
