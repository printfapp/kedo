import { describe, expect, it } from "vitest";
import { parsePlan, slugify, stringifyPlan, uniqueKey } from "./plan";
import { schedule } from "./schedule";
import { formatLocal } from "./time";

// The format's example (Weekend chores), with dinner "not before 10:30".
const EXAMPLE = `kedo: 1
project: Weekend chores
start: 2026-12-12 09:00
timezone: Asia/Shanghai
people: [Me, Alex]
tasks:
  - id: clean
    name: Clean house
    tasks:
      - { id: sweep, name: Sweep floor, dur: 30m, who: Me,   tags: [chores] }
      - { id: mop,   name: Mop floor,   dur: 20m, who: Me,   tags: [chores], after: sweep }
      - { id: wash,  name: Laundry,     dur: 1h20, who: Alex, tags: [chores] }
  - { id: read, name: Read book, dur: 1h, who: Me, tags: [reading], at: "10:00" }   # manual
  - id: dinner
    name: Dinner prep
    not_before: "10:30"
    tasks:
      - { id: buy,  name: Buy groceries, dur: 40m, who: Alex, tags: [errands] }
      - { id: rice, name: Cook rice,     dur: 30m, who: Me,   tags: [cooking], after: buy }
      - { id: soup, name: Cook soup,     dur: 50m, who: Me,   tags: [cooking], after: "ss:rice" }
  - { id: ready, name: Dinner ready, milestone: true, after: [soup, rice] }
`;

describe("parsePlan", () => {
  const { doc, issues } = parsePlan(EXAMPLE);

  it("reads the example without issues", () => {
    expect(issues).toEqual([]);
    expect(doc?.project.name).toBe("Weekend chores");
    expect(doc?.tasks.map((t) => t.key)).toEqual([
      "clean",
      "sweep",
      "mop",
      "wash",
      "read",
      "dinner",
      "buy",
      "rice",
      "soup",
      "ready",
    ]);
    expect(doc?.tags).toEqual(["chores", "reading", "errands", "cooking"]);
  });

  it("maps fields", () => {
    const tz = "Asia/Shanghai";
    const read = doc?.tasks.find((t) => t.key === "read");
    expect(read).toMatchObject({ mode: "manual", durationMin: 60, assignees: ["Me"], parentKey: null });
    expect(formatLocal(read?.pinnedStart ?? 0, tz)).toBe("2026-12-12 10:00");
    expect(doc?.tasks.find((t) => t.key === "wash")).toMatchObject({ durationMin: 80, parentKey: "clean" });
    expect(doc?.tasks.find((t) => t.key === "ready")).toMatchObject({ kind: "milestone", durationMin: 0 });
    expect(doc?.deps).toContainEqual({ pred: "rice", succ: "soup", type: "SS", lagMin: 0 });
    expect(doc?.deps.filter((d) => d.succ === "ready").map((d) => d.pred)).toEqual(["soup", "rice"]);
  });

  it("schedules to the expected times", () => {
    if (!doc) throw new Error("no doc");
    const tasks = doc.tasks.map((t, i) => ({
      id: t.key,
      parentId: t.parentKey,
      sort: String(i).padStart(4, "0"),
      kind: t.kind,
      mode: t.mode,
      durationMin: t.durationMin,
      pinnedStart: t.pinnedStart,
      assigneeId: t.assignees[0] ?? null,
      assigneeIds: t.assignees,
      start: null,
      end: null,
    }));
    const deps = doc.deps.map((d) => ({
      id: `${d.pred}>${d.succ}`,
      predId: d.pred,
      succId: d.succ,
      type: d.type,
      lagMin: d.lagMin,
    }));
    const r = schedule({ projectStart: doc.project.startAt ?? 0, tasks, deps });
    const tz = doc.project.timezone;
    expect(formatLocal(r.times.get("soup")?.start ?? 0, tz)).toBe("2026-12-12 11:10");
    expect(formatLocal(r.finish, tz)).toBe("2026-12-12 12:00");
  });

  it("generates keys for tasks without ids, never colliding with explicit ones", () => {
    const { doc: d } = parsePlan(`kedo: 1
project: P
tasks:
  - { name: Write report }
  - { name: Write report }
  - { id: write-report, name: Other }
  - { name: 写报告 }
`);
    expect(d?.tasks.map((t) => t.key)).toEqual(["write-report-2", "write-report-3", "write-report", "task"]);
  });

  it("reports problems with their paths", () => {
    const { doc: d, issues: errs } = parsePlan(`kedo: 2
project: ""
timezone: UTC
tasks:
  - { id: a, name: A, dur: soon }
  - { id: a, name: B, after: [nobody, "a+zz"] }
  - { name: "" , at: "25:00" }
`);
    expect(d).toBeNull();
    expect(errs.map((e) => e.path)).toEqual([
      "kedo",
      "project",
      "tasks[1].id",
      "tasks[0].dur",
      "tasks[1].after[1]",
      "tasks[2].name",
      "tasks[2].at",
      "tasks[1].after[0]",
    ]);
  });

  it("reports YAML syntax errors", () => {
    const { doc: d, issues: errs } = parsePlan("kedo: 1\ntasks: [\n");
    expect(d).toBeNull();
    expect(errs.length).toBeGreaterThan(0);
  });
});

describe("stringifyPlan", () => {
  it("round-trips the example", () => {
    const first = parsePlan(EXAMPLE).doc;
    if (!first) throw new Error("no doc");
    const text = stringifyPlan(first);
    const again = parsePlan(text);
    expect(again.issues).toEqual([]);
    expect(again.doc).toEqual(first);
  });

  it("writes compact, readable YAML", () => {
    const first = parsePlan(EXAMPLE).doc;
    if (!first) throw new Error("no doc");
    const text = stringifyPlan(first);
    expect(text).toContain("start: 2026-12-12 09:00");
    expect(text).toContain("- { id: mop, name: Mop floor, dur: 20m, who: Me, tags: [ chores ], after: sweep }");
    expect(text).toContain("at: 10:00");
    expect(text).toMatch(/after: "?ss:rice"?/);
    expect(text).toContain("not_before: 10:30");
  });
});

describe("at: later", () => {
  it("makes an unscheduled (manual, unpinned) task and writes it back", () => {
    const text = "kedo: 1\nproject: P\ntasks:\n  - { id: call, name: Call plumber, dur: 15m, at: later }\n";
    const { doc, issues } = parsePlan(text);
    expect(issues).toEqual([]);
    expect(doc?.tasks[0]).toMatchObject({ mode: "manual", pinnedStart: null });
    if (!doc) throw new Error("no doc");
    expect(stringifyPlan(doc)).toContain("at: later");
  });
});

describe("ids that look like a lag", () => {
  it("reads after: task-3 as the id task-3 when it exists (names without Latin letters)", () => {
    const text =
      "kedo: 1\nproject: P\ntasks:\n  - { id: task, name: 起床, dur: 10m }\n  - { id: task-2, name: 穿衣服, dur: 5m, after: task }\n  - { id: task-3, name: 换尿布, dur: 5m, after: [task-2, task-2+5m] }\n  - { id: rice, name: Rice, dur: 5m, after: rice-x-5m }\n  - { id: rice-x, name: X, dur: 5m }\n";
    const { doc, issues } = parsePlan(text);
    expect(issues).toEqual([]);
    expect(doc?.deps.map((d) => [d.pred, d.succ, d.lagMin])).toEqual([
      ["task", "task-2", 0],
      ["task-2", "task-3", 0],
      ["task-2", "task-3", 5],
      ["rice-x", "rice", -5],
    ]);
  });
});

describe("optional", () => {
  it("reads optional: true / skipped and writes them back", () => {
    const text =
      "kedo: 1\nproject: P\ntasks:\n  - { id: a, name: Cake, dur: 20m, optional: true }\n  - { id: b, name: Taxi, dur: 30m, optional: skipped }\n";
    const { doc, issues } = parsePlan(text);
    expect(issues).toEqual([]);
    expect(doc?.tasks.map((t) => [t.optional, t.skipped])).toEqual([
      [true, false],
      [true, true],
    ]);
    if (!doc) throw new Error("no doc");
    const out = stringifyPlan(doc);
    expect(out).toContain("optional: true");
    expect(out).toContain("optional: skipped");
  });
  it("reports other values", () => {
    const { issues } = parsePlan("kedo: 1\nproject: P\ntasks:\n  - { id: c, name: X, optional: maybe }\n");
    expect(issues.map((i) => i.path)).toEqual(["tasks[0].optional"]);
  });
});

describe("keys", () => {
  it("slugifies names", () => {
    expect(slugify("Cook rice!")).toBe("cook-rice");
    expect(slugify("Café au lait")).toBe("cafe-au-lait");
    expect(slugify("做饭")).toBe("task");
  });

  it("makes keys unique", () => {
    const taken = new Set(["a"]);
    expect([uniqueKey("a", taken), uniqueKey("a", taken), uniqueKey("b", taken)]).toEqual(["a-2", "a-3", "b"]);
  });
});

describe("after: with hyphenated ids", () => {
  it("tells ids with - from lags", () => {
    const { doc, issues } = parsePlan(`kedo: 1
project: x
start: 2026-12-12 09:00
tasks:
  - { id: buy-groceries, name: Buy, dur: 30m }
  - { id: cook-rice, name: Rice, dur: 30m, after: buy-groceries }
  - { id: soup, name: Soup, dur: 30m, after: [ss:cook-rice, buy-groceries+10m, cook-rice-5m] }
`);
    expect(issues).toEqual([]);
    expect(doc?.deps).toEqual([
      { pred: "buy-groceries", succ: "cook-rice", type: "FS", lagMin: 0 },
      { pred: "cook-rice", succ: "soup", type: "SS", lagMin: 0 },
      { pred: "buy-groceries", succ: "soup", type: "FS", lagMin: 10 },
      { pred: "cook-rice", succ: "soup", type: "FS", lagMin: -5 },
    ]);
    expect(parsePlan(stringifyPlan(doc as NonNullable<typeof doc>)).doc?.deps).toEqual(doc?.deps);
  });
});
