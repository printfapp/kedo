// Operations as the CLI and MCP server use them: plan a day, change it, log
// time, report, export/import, on any store (ops.test.ts: a .kedo workspace in
// memory). One suite, run on each store it's given.
import type { KedoStore } from "@kedo/client";
import { zonedEpoch } from "@kedo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  add,
  addTrackers,
  agenda,
  type Ctx,
  check,
  done,
  entries,
  exportPlan,
  importPlan,
  link,
  log,
  newProject,
  OpError,
  projects,
  remove,
  report,
  tasks,
  timerStart,
  timerStop,
  track,
  trackersList,
  update,
} from "./index";

const TZ = "Asia/Shanghai";
// A fixed "now": Wed 9 Dec 2026, 08:00 in Shanghai.
const NOW = zonedEpoch(2026, 12, 9, 8, 0, TZ);

export interface OpenStore {
  label: string;
  open: () => Promise<{ c: KedoStore; close: () => Promise<void> }>;
}

export function opsSuite(stores: OpenStore[]) {
  describe.each(stores)(
    "kedo operations on $label",
    ({ open }) => {
      let c: KedoStore;
      let close: () => Promise<void> = async () => {};
      let ctx: Ctx;
      let dayId = "";
      let now = NOW;

      beforeAll(async () => {
        ({ c, close } = await open());
        dayId = (await c.createProject({ name: "Day", startAt: zonedEpoch(2026, 12, 9, 7, 0, TZ), timezone: TZ })).id;
        ctx = { c, now: () => now, tz: TZ, defaultProject: null };
      });
      afterAll(async () => {
        await close();
      });

      it("plans a day from quick-add lines", async () => {
        const r = await add.run(ctx, {
          lines: [
            "Buy groceries 40m @Alex #errands !9:00",
            'Cook rice 30m #cooking >"Buy groceries"',
            'Cook soup 50m #cooking >ss:"Cook rice"',
            "Wake up 1h30 !7:30 ~daily",
            "Poop 10m !anytime",
            "Call plumber 15m !later",
          ],
        });
        expect(r.text).toContain("Added 6 task(s) to Day");
        const a = await agenda.run(ctx, {});
        expect(a.text.split("\n")).toEqual([
          "Wed 9 Dec",
          "  07:30–09:00  Wake up @Me  [4@2026-12-09]",
          "  09:00–09:40  Buy groceries @Alex #errands  [1]",
          "  09:40–10:10  Cook rice @Me #cooking  [2]",
          "  09:40–10:30  Cook soup @Me #cooking  [3]",
          "Waiting for a time: Call plumber (15m)",
          "Anytime: Poop",
          "Overlaps: Me: 2 Cook rice and 3 Cook soup, 09:40–10:10",
          "(times in Asia/Shanghai)",
        ]);
        // Routines v2: days are computed, nothing is generated.
        expect((await c.loadProject(dayId)).tasks).toHaveLength(6);
        expect((await agenda.run(ctx, { date: "tomorrow" })).text).toContain(
          "07:30–09:00  Wake up @Me  [4@2026-12-10]",
        );
      });

      it("finds tasks by WBS, name or prefix, and lists candidates when unsure", async () => {
        await expect(done.run(ctx, { task: "Cook" })).rejects.toThrow(/matches 2 tasks: 2 Cook rice; 3 Cook soup/);
        await expect(done.run(ctx, { task: "nothing like it" })).rejects.toBeInstanceOf(OpError);
        const r = await update.run(ctx, { task: "Cook soup", start: "11:00", who: "Alex", addTags: ["dinner"] });
        expect(r.text).toBe("Updated: 3 Cook soup · 2026-12-09 11:00–11:50 · 50m · @Alex · #cooking #dinner");
      });

      it("links, ticks checklists, logs time and runs timers", async () => {
        const l = await link.run(ctx, { before: "Cook rice", after: "Call plumber", lag: "10m" });
        expect(l.text).toContain("2 Cook rice → 6 Call plumber (FS +10m)");
        await update.run(ctx, { task: "Call plumber", start: "auto" });
        expect((await tasks.run(ctx, { filter: "plumber" })).text).toContain("6 Call plumber · 2026-12-09 10:20–10:35");

        // The routine's checklist is the template; ticking a day stores that day only.
        const routineId = (await c.loadProject(dayId)).tasks.find((t) => t.name === "Wake up")?.id ?? "";
        await c.updateTask(routineId, {
          checklist: [
            { text: "Dress", done: false },
            { text: "Diaper", done: false },
          ],
        });
        expect((await check.run(ctx, { task: "Wake up@today", item: "dress" })).text).toContain("☑ Dress  ☐ Diaper");
        expect((await check.run(ctx, { task: "Wake up@today", item: "2" })).text).toContain("✓ done");
        const stored = (await c.loadProject(dayId)).tasks.filter((t) => t.occurrenceOf === routineId);
        expect(stored.map((t) => [t.occursOn, t.doneAt != null])).toEqual([["2026-12-09", true]]);
        expect((await agenda.run(ctx, {})).text).toContain("07:30–09:00  Wake up @Me ☑2/2  ✓  [4@2026-12-09]");

        // Scopes: this day, all days, this and following.
        await update.run(ctx, { task: "Wake up@tomorrow", duration: "1h" });
        await update.run(ctx, { task: "Wake up@12-11", name: "Get up", scope: "all" });
        await update.run(ctx, { task: "4@12-12", start: "7:00", scope: "following" });
        const week = (await agenda.run(ctx, { days: 4 })).text;
        expect(week).toContain("07:30–08:30  Get up @Me"); // the 10th: 1h for this day only, renamed with all days
        expect(week).toContain("07:30–09:00  Get up @Me"); // the 11th: all days
        expect(week).toContain("07:00–08:30  Get up @Me"); // the 12th: the new routine
        const all = (await c.loadProject(dayId)).tasks;
        expect(all.find((t) => t.id === routineId)?.repeatUntil).toBe("2026-12-11");
        // A part: each day gets it.
        await add.run(ctx, { lines: ["Stretch 10m ^4"] }); // two routines are called "Get up" now: by WBS
        expect((await agenda.run(ctx, { date: "12-11" })).text).toContain("Stretch @Me");
        // Deleting one day skips it.
        expect((await remove.run(ctx, { task: "4@12-11" })).text).toBe("“Get up”: skipped 2026-12-11.");
        expect((await agenda.run(ctx, { date: "12-11" })).text).not.toContain("Get up");

        expect((await log.run(ctx, { task: "Poop", time: "10m" })).text).toMatch(
          /^Logged 10m on 6 Poop \(2026-12-09 07:50–08:00, Me\)/,
        );
        expect((await log.run(ctx, { task: "Buy groceries", time: "9:00-9:45", who: "Alex" })).text).toContain(
          "Logged 45m",
        );
        await timerStart.run(ctx, { task: "Cook rice" });
        now += 25;
        expect((await timerStop.run(ctx, {})).text).toBe("■ Cook rice — 25m");
        expect((await agenda.run(ctx, {})).text).toContain("Anytime: Poop ×1 today");
      });

      it("tracks Poop and Feed, lists the day's entries and the trackers", async () => {
        const at = now; // 08:25 by now
        expect((await trackersList.run(ctx, {})).text).toBe(
          "No trackers yet. Add a ready-made set: add-trackers health | habits | baby.",
        );
        expect((await addTrackers.run(ctx, { set: "baby" })).text).toBe("Added 💩 Poop, 🍼 Feed, 😴 Sleep, 🧷 Diaper.");
        expect((await addTrackers.run(ctx, { set: "baby" })).text).toBe("Nothing added: the workspace has them all.");
        expect((await track.run(ctx, { line: "poop soft yellow" })).text).toBe("Logged 08:25 💩 Poop · soft · yellow.");
        expect((await track.run(ctx, { line: "feed formula 120ml 7:30" })).text).toBe(
          "Logged 07:30 🍼 Feed · bottle (formula) · 120 ml.",
        );
        expect((await track.run(ctx, { line: "feed breast L 6:00-6:20 sleepy" })).text).toBe(
          "Logged 06:00–06:20 🍼 Feed · breast L · sleepy.",
        );
        await expect(track.run(ctx, { line: "poop 8:00-8:10" })).rejects.toThrow("Poop is a moment, not a span.");
        await expect(track.run(ctx, { line: "feed bottle" })).rejects.toThrow(
          "bottle (formula) or bottle (breast milk)?",
        );
        const e = await entries.run(ctx, {});
        expect(e.text.split("\n")).toEqual([
          "Wed 9 Dec",
          "💩 Poop: 1, last 0m ago",
          "🍼 Feed: 2, 120 ml, last 55m ago",
          "😴 Sleep: 0",
          "🧷 Diaper: 0",
          "",
          "06:00–06:20 🍼 Feed · breast L · sleepy",
          "07:30 🍼 Feed · bottle (formula) · 120 ml",
          "08:25 💩 Poop · soft · yellow",
        ]);
        expect(at).toBe(now);
        expect((await trackersList.run(ctx, {})).text).toContain("Kind: breast L · breast R");
        // Tracker entries aren't logged time.
        expect((await c.loadProject(dayId)).logs.every((l) => l.note !== "sleepy")).toBe(true);
      });

      it("reports planned and actual time", async () => {
        const r = await report.run(ctx, { range: "today", by: "person" });
        expect(r.text).toContain("| Alex | 1h 30m / 45m |"); // groceries 40m + soup 50m; 45m logged
        expect(r.text).toContain("Planned");
        // Counts: today's tracked entries.
        expect(r.text).toMatch(/💩 Poop: 1 · 🍼 Feed: 2 \(120 ml\)/);
        expect(r.data).toMatchObject({
          counts: { trackers: expect.arrayContaining([expect.objectContaining({ tracker: "Feed", count: 2 })]) },
        });
      });

      it("exports YAML and imports it back as a new project", async () => {
        const y = await exportPlan.run(ctx, { format: "yaml" });
        expect(y.text).toContain("repeat: daily");
        expect(y.text).toContain("at: anytime");
        const preview = await importPlan.run(ctx, {
          text: y.text.replace("project: Day", "project: Copy"),
          newProject: true,
        });
        expect(preview.text).toContain("Preview only");
        const done2 = await importPlan.run(ctx, {
          text: y.text.replace("project: Day", "project: Copy"),
          newProject: true,
          apply: true,
        });
        expect(done2.text).toMatch(/new project “Copy”: 8 added/); // + the split routine and its part
        expect((await projects.run(ctx, {})).text).toContain("Copy");
        // With two projects, commands need to say which.
        await expect(tasks.run(ctx, {})).rejects.toThrow(/Several projects/);
        expect((await tasks.run(ctx, { project: "copy" })).text).toContain("Cook soup");
      });

      it("deletes, asking for confirmation when there are subtasks", async () => {
        await add.run(ctx, { project: "Day", lines: ["Errands", "Post 10m ^Errands"] });
        await expect(remove.run(ctx, { project: "Day", task: "Errands" })).rejects.toThrow(/withSubtasks/);
        expect((await remove.run(ctx, { project: "Day", task: "Call plumber" })).text).toBe("Deleted 7 Call plumber."); // after the split routine
      });

      it("optional tasks: !maybe, then skipped (no time; the next task moves up)", async () => {
        const p = await c.createProject({ name: "Maybe", startAt: zonedEpoch(2026, 12, 9, 10, 0, TZ), timezone: TZ });
        const local = { ...ctx, defaultProject: p.id };
        await add.run(local, { lines: ["Shop 30m", "Cake 20m !maybe >Shop", "Eat 15m >Cake"] });
        let list = (await agenda.run(local, { project: p.id })).text;
        expect((await tasks.run(local, { project: p.id })).text).toContain("optional");
        expect(list).toContain("Cake");
        expect(list).toMatch(/10:50–11:05\s+Eat/);
        await update.run(local, { task: "Cake", optional: "skipped" });
        list = (await agenda.run(local, { project: p.id })).text;
        expect(list).not.toContain("Cake");
        expect(list).toMatch(/10:30–10:45\s+Eat/);
        const y = await exportPlan.run(local, { project: p.id, format: "yaml" });
        expect(y.text).toContain("optional: skipped");
        // Several people on one task: "Me, Alex"; each is listed, and YAML has both.
        await update.run(local, { task: "Shop", who: "Me, Alex" });
        expect((await tasks.run(local, { project: p.id })).text).toMatch(/Shop.*@Me @Alex/);
        expect((await exportPlan.run(local, { project: p.id, format: "yaml" })).text).toContain("who: [ Me, Alex ]");
      });

      it("makes a project: at the next whole hour, in the time zone; names must be new", async () => {
        const r = await newProject.run(ctx, { name: "Garden" });
        expect(r.text).toBe("Made project “Garden” (Asia/Shanghai, starts 2026-12-09 09:00).");
        await expect(newProject.run(ctx, { name: "garden" })).rejects.toThrow(/already/);
        await expect(newProject.run(ctx, { name: "Trip", timezone: "Mars/Base" })).rejects.toThrow(/time zone/);
        const london = await newProject.run(ctx, { name: "Trip", timezone: "Europe/London" });
        expect((london.data as { timezone: string }).timezone).toBe("Europe/London");
        await add.run(ctx, { project: "Garden", lines: ["Weed 30m"] });
        expect((await tasks.run(ctx, { project: "Garden" })).text).toContain("Weed");
      });

      it("times a task as its span tracker: one entry, the amount on stop", async () => {
        const feed = (await c.listTrackers()).find((t) => t.name === "Feed");
        if (!feed) throw new Error("no Feed");
        const baby = await c.createProject({ name: "Baby", timezone: TZ });
        const bottle = await c.createTask(baby.id, { name: "Bottle", sort: "a0", trackerId: feed.id });
        expect((await timerStart.run(ctx, { project: "Baby", task: "Bottle" })).text).toMatch(/, logged as Feed\.$/);
        now += 20;
        await expect(timerStop.run(ctx, { amount: 1, who: "Alex" })).rejects.toThrow(/No timer/);
        expect((await timerStop.run(ctx, { amount: 120 })).text).toBe("■ Bottle — 20m, 120 ml");
        expect((await c.listEntries({ trackerId: feed.id })).filter((e) => e.taskId === bottle.id)).toMatchObject([
          { amount: 120, unit: "ml", end: now, running: false },
        ]);
        expect((await log.run(ctx, { project: "Baby", task: "Bottle", time: "5m" })).text).toMatch(/, as Feed\.$/);
      });
    },
    30_000,
  ); // a server: many requests per test
}
