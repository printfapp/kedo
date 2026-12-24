import { describe, expect, it } from "vitest";
import {
  buildCounts,
  buildPivot,
  buildReport,
  finishedVariance,
  pivotToCsv,
  pivotToMarkdown,
  type ReportLog,
  type ReportTask,
} from "./report";

const hm = (h: number, m = 0) => h * 60 + m;
const t = (id: string, assigneeId: string | null, tagIds: string[], start: number, end: number): ReportTask => ({
  id,
  kind: "task",
  mode: "auto",
  pinnedStart: null,
  assigneeId,
  tagIds,
  start,
  end,
  durationMin: end - start,
  doneAt: null,
});

// A sample Reports board.
const tasks = [
  t("sweep", "me", ["chores"], hm(9), hm(9, 30)),
  t("mop", "me", ["chores"], hm(9, 30), hm(9, 50)),
  t("laundry", "alex", ["chores"], hm(9), hm(10, 20)),
  t("read", "me", ["reading"], hm(10), hm(11)),
  t("buy", "alex", ["errands"], hm(10, 30), hm(11, 10)),
  t("rice", "me", ["cooking"], hm(11, 10), hm(11, 40)),
  t("soup", "me", ["cooking"], hm(11, 10), hm(12)),
  { ...t("ready", null, [], hm(12), hm(12)), kind: "milestone" as const },
];
const logs: ReportLog[] = [
  { taskId: "sweep", personId: null, startedAt: hm(9, 5), endedAt: hm(9, 40) },
  { taskId: "laundry", personId: "alex", startedAt: hm(9), endedAt: hm(10, 20) },
  { taskId: "read", personId: "me", startedAt: hm(10), endedAt: null }, // running
];
const now = hm(10, 45);
const day = { from: 0, to: hm(24) };

describe("buildReport", () => {
  it("tag × person matches the sample", () => {
    const r = buildReport({ tasks, logs, ...day, groupBy: "tagPerson", now });
    const cell = (tag: string, person: string) => r.rows.find((x) => x.tagId === tag && x.personId === person);
    expect(cell("chores", "me")).toMatchObject({ plannedMin: 50, actualMin: 35 });
    expect(cell("chores", "alex")).toMatchObject({ plannedMin: 80, actualMin: 80 });
    expect(cell("reading", "me")).toMatchObject({ plannedMin: 60, actualMin: 45 });
    expect(cell("cooking", "me")).toMatchObject({ plannedMin: 80, actualMin: 0 });
    expect(cell("errands", "alex")).toMatchObject({ plannedMin: 40, actualMin: 0 });
    expect(r.total).toEqual({ plannedMin: 310, actualMin: 160 });
  });

  it("groups by person", () => {
    const r = buildReport({ tasks, logs, ...day, groupBy: "person", now });
    expect(r.rows.map((x) => [x.personId, x.plannedMin, x.actualMin])).toEqual([
      ["me", 190, 80],
      ["alex", 120, 80],
    ]);
  });

  it("groups by tag and keeps untagged work", () => {
    const r = buildReport({
      tasks: [...tasks, t("misc", "me", [], hm(13), hm(13, 15))],
      logs,
      ...day,
      groupBy: "tag",
      now,
    });
    expect(r.rows.find((x) => x.tagId === null)).toMatchObject({ plannedMin: 15, personId: null });
    expect(r.rows.find((x) => x.tagId === "chores")).toMatchObject({ plannedMin: 130, actualMin: 115 });
  });

  it("clips to the range", () => {
    const r = buildReport({ tasks, logs, from: hm(9, 15), to: hm(9, 45), groupBy: "person", now });
    expect(r.rows.find((x) => x.personId === "me")).toMatchObject({ plannedMin: 30, actualMin: 25 });
  });

  it("counts a multi-tag task in each tag but once in the total", () => {
    const r = buildReport({
      tasks: [t("x", "me", ["a", "b"], 0, 60)],
      logs: [],
      ...day,
      groupBy: "tag",
      now,
    });
    expect(r.rows.map((x) => [x.tagId, x.plannedMin])).toEqual([
      ["a", 60],
      ["b", 60],
    ]);
    expect(r.total.plannedMin).toBe(60);
  });

  it("lists the tasks behind a row for drill-down", () => {
    const r = buildReport({ tasks, logs, ...day, groupBy: "tagPerson", now });
    const chores = r.rows.find((x) => x.tagId === "chores" && x.personId === "me");
    expect(chores?.tasks).toEqual([
      { id: "sweep", plannedMin: 30, actualMin: 35 },
      { id: "mop", plannedMin: 20, actualMin: 0 },
    ]);
  });

  it("leaves Inbox tasks out of planned time but counts their logs", () => {
    const inbox: ReportTask = { ...t("call", "me", [], hm(9), hm(9, 15)), mode: "manual" };
    const r = buildReport({
      tasks: [inbox],
      logs: [{ taskId: "call", personId: "me", startedAt: hm(14), endedAt: hm(14, 10) }],
      ...day,
      groupBy: "person",
      now,
    });
    expect(r.total).toEqual({ plannedMin: 0, actualMin: 10 });
  });
});

describe("finishedVariance", () => {
  it("compares done tasks' duration with all their logged time", () => {
    const done = tasks.map((x) => (x.id === "sweep" || x.id === "mop" ? { ...x, doneAt: hm(10) } : x));
    // sweep: planned 30, logged 35. mop: done but never logged, so left out.
    expect(finishedVariance(done, logs, 0, hm(24), now)).toEqual({ count: 1, plannedMin: 30, actualMin: 35 });
    expect(finishedVariance(done, logs, hm(11), hm(24), now).count).toBe(0);
  });
});

describe("buildPivot", () => {
  const people = ["me", "alex"];
  const names = { me: "Me", alex: "Alex" } as Record<string, string>;
  const opts = {
    tagName: (id: string | null) => (id ? `#${id}` : "(untagged)"),
    personName: (id: string | null) => (id ? (names[id] ?? id) : "Nobody"),
  };

  it("pivots tags × people with per-person totals", () => {
    const p = buildPivot(
      { tasks, logs, ...day, groupBy: "tagPerson", now },
      { tags: ["chores", "reading", "cooking", "errands"], people },
    );
    expect(p.rows).toEqual(["chores", "reading", "cooking", "errands"]);
    expect(p.cols).toEqual(["me", "alex"]);
    expect(p.cell("reading", "alex")).toBeUndefined();
    expect(p.rowTotal("chores")).toEqual({ plannedMin: 130, actualMin: 115 });
    expect(p.colTotal("me")).toMatchObject({ plannedMin: 190, actualMin: 80 });
    expect(p.max).toBe(80);
  });

  it("does not double count a two-tag task in the person total", () => {
    const p = buildPivot({ tasks: [t("x", "me", ["a", "b"], 0, 60)], logs: [], ...day, groupBy: "tagPerson", now });
    expect(p.rowTotal("a").plannedMin + p.rowTotal("b").plannedMin).toBe(120);
    expect(p.colTotal("me").plannedMin).toBe(60);
  });

  it("exports Markdown like the sample table", () => {
    const p = buildPivot(
      { tasks, logs, ...day, groupBy: "tagPerson", now },
      { tags: ["chores", "reading", "cooking", "errands"], people },
    );
    expect(pivotToMarkdown(p, { ...opts, measure: "both" })).toBe(
      [
        "| Tag | Me | Alex | Total |",
        "| --- | ---: | ---: | ---: |",
        "| #chores | 50m / 35m | 1h 20m / 1h 20m | 2h 10m / 1h 55m |",
        "| #reading | 1h / 45m | — | 1h / 45m |",
        "| #cooking | 1h 20m / 0m | — | 1h 20m / 0m |",
        "| #errands | — | 40m / 0m | 40m / 0m |",
        "| **Total** | 3h 10m / 1h 20m | 2h / 1h 20m | 5h 10m / 2h 40m |",
        "",
      ].join("\n"),
    );
  });

  it("exports CSV in minutes, one column per measure", () => {
    const p = buildPivot({ tasks, logs, ...day, groupBy: "person", now }, { people });
    expect(pivotToCsv(p, { ...opts, measure: "both" }).split("\r\n")).toEqual([
      "Person,Total planned (min),Total actual (min)",
      "Me,190,80",
      "Alex,120,80",
      "Total,310,160",
      "",
    ]);
    const q = buildPivot({ tasks, logs, ...day, groupBy: "tagPerson", now }, { people });
    expect(pivotToCsv(q, { ...opts, measure: "planned" }).split("\r\n")[0]).toBe(
      "Tag,Me planned (min),Alex planned (min),Total planned (min)",
    );
  });
});

describe("several assignees", () => {
  const t = {
    id: "t",
    kind: "task" as const,
    mode: "auto" as const,
    pinnedStart: null,
    assigneeId: "me",
    assigneeIds: ["me", "alex"],
    tagIds: ["home"],
    start: 0,
    end: 60,
    durationMin: 60,
    doneAt: null,
  };
  it("gives each person the full time; by tag it counts once", () => {
    const byPerson = buildReport({ tasks: [t], logs: [], from: 0, to: 1440, groupBy: "person", now: 0 });
    expect(byPerson.rows.map((r) => [r.personId, r.plannedMin])).toEqual([
      ["alex", 60],
      ["me", 60],
    ]);
    expect(byPerson.total.plannedMin).toBe(120);
    const byTag = buildReport({ tasks: [t], logs: [], from: 0, to: 1440, groupBy: "tag", now: 0 });
    expect(byTag.total.plannedMin).toBe(60);
  });
});

describe("buildCounts", () => {
  it("counts tasks planned and done, tracker entries, and planned amounts against recorded ones", () => {
    const task = (id: string, start: number, extra: object = {}) => ({
      id,
      kind: "task" as const,
      mode: "auto" as const,
      pinnedStart: null,
      assigneeId: null,
      tagIds: [],
      start,
      end: start + 30,
      durationMin: 30,
      doneAt: null,
      ...extra,
    });
    const entry = (id: string, e: object) => ({
      id,
      taskId: null,
      trackerId: null,
      personId: null,
      at: 10,
      end: null,
      running: false,
      amount: null,
      unit: "",
      values: {},
      note: "",
      ...e,
    });
    const c = buildCounts({
      tasks: [
        task("a", 10, { doneAt: 50, planAmount: 200, planUnit: "ml" }),
        task("b", 60, { planAmount: 200, planUnit: "ml" }),
        task("c", 500), // after the range
        task("m", 20, { kind: "milestone" }),
      ],
      entries: [
        entry("1", { trackerId: "poop" }),
        entry("2", { trackerId: "feed", amount: 120, unit: "ml" }),
        entry("3", { trackerId: "feed", taskId: "a", amount: 180, unit: "ml" }),
      ],
      from: 0,
      to: 100,
    });
    expect(c).toEqual({
      planned: 2,
      done: 1,
      trackers: [
        { trackerId: "poop", count: 1, amounts: {} },
        { trackerId: "feed", count: 2, amounts: { ml: 300 } },
      ],
      amounts: [{ unit: "ml", planned: 400, actual: 180 }],
    });
  });
});
