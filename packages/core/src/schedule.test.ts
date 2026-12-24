import { describe, expect, it } from "vitest";
import {
  CycleError,
  changedTimes,
  isUnscheduled,
  linkCycle,
  type SchedDep,
  type SchedTask,
  schedule,
} from "./schedule";

// Minutes on Sat 12 Dec: 9:00 → 540 etc. Using 0 = midnight keeps numbers readable.
const hm = (h: number, m = 0) => h * 60 + m;

let sortSeq = 0;
function task(id: string, over: Partial<SchedTask> = {}): SchedTask {
  sortSeq += 1;
  return {
    id,
    parentId: null,
    sort: String(sortSeq).padStart(4, "0"),
    kind: "task",
    mode: "auto",
    durationMin: 0,
    pinnedStart: null,
    assigneeId: null,
    start: null,
    end: null,
    ...over,
  };
}
const dep = (predId: string, succId: string, type: SchedDep["type"] = "FS", lagMin = 0): SchedDep => ({
  id: `${predId}>${succId}`,
  predId,
  succId,
  type,
  lagMin,
});

/** A sample "Weekend chores" project. */
function weekend() {
  const tasks = [
    task("clean"),
    task("sweep", { parentId: "clean", durationMin: 30, assigneeId: "me" }),
    task("mop", { parentId: "clean", durationMin: 20, assigneeId: "me" }),
    task("laundry", { parentId: "clean", durationMin: 80, assigneeId: "alex" }),
    task("read", { durationMin: 60, assigneeId: "me", mode: "manual", pinnedStart: hm(10) }),
    task("dinner", { pinnedStart: hm(10, 30) }),
    task("buy", { parentId: "dinner", durationMin: 40, assigneeId: "alex" }),
    task("rice", { parentId: "dinner", durationMin: 30, assigneeId: "me" }),
    task("soup", { parentId: "dinner", durationMin: 50, assigneeId: "me" }),
    task("ready", { kind: "milestone" }),
  ];
  const deps = [
    dep("sweep", "mop"),
    dep("buy", "rice"),
    dep("rice", "soup", "SS"),
    dep("soup", "ready"),
    dep("rice", "ready"),
  ];
  return { projectStart: hm(9), tasks, deps };
}

const at = (r: ReturnType<typeof schedule>, id: string) => {
  const t = r.times.get(id);
  if (!t) throw new Error(`no times for ${id}`);
  return t;
};

describe("schedule — a sample project", () => {
  const r = schedule(weekend());

  it("computes start/end for leaves, summaries and milestones", () => {
    const se = (id: string) => [at(r, id).start, at(r, id).end];
    expect(se("sweep")).toEqual([hm(9), hm(9, 30)]);
    expect(se("mop")).toEqual([hm(9, 30), hm(9, 50)]);
    expect(se("laundry")).toEqual([hm(9), hm(10, 20)]);
    expect(se("clean")).toEqual([hm(9), hm(10, 20)]);
    expect(se("read")).toEqual([hm(10), hm(11)]);
    expect(se("buy")).toEqual([hm(10, 30), hm(11, 10)]); // pinned parent = start no earlier than
    expect(se("rice")).toEqual([hm(11, 10), hm(11, 40)]);
    expect(se("soup")).toEqual([hm(11, 10), hm(12)]); // SS rice
    expect(se("dinner")).toEqual([hm(10, 30), hm(12)]);
    expect(se("ready")).toEqual([hm(12), hm(12)]);
    expect(r.finish).toBe(hm(12));
    expect(at(r, "clean").summary).toBe(true);
  });

  it("finds slack and the critical path", () => {
    const critical = [...r.times].filter(([, t]) => t.critical).map(([id]) => id);
    expect(critical.sort()).toEqual(["buy", "dinner", "ready", "rice", "soup"]);
    expect(at(r, "sweep").slack).toBe(130);
    expect(at(r, "mop").slack).toBe(130);
    expect(at(r, "laundry").slack).toBe(100);
    expect(at(r, "read").slack).toBe(60);
    expect(at(r, "clean").slack).toBe(100);
  });

  it("flags same-person overlaps but moves nothing", () => {
    expect(r.overlaps).toEqual([{ personId: "me", a: "rice", b: "soup", from: hm(11, 10), to: hm(11, 40) }]);
    expect(r.violations).toEqual([]);
  });
});

describe("schedule — dependency types and lag", () => {
  const base = (type: SchedDep["type"], lag = 0) =>
    schedule({
      projectStart: 0,
      tasks: [task("a", { durationMin: 60 }), task("b", { durationMin: 30 })],
      deps: [dep("a", "b", type, lag)],
    }).times.get("b");

  it.each([
    ["FS", 0, 60],
    ["FS", 15, 75],
    ["FS", -20, 40],
    ["SS", 10, 10],
    ["FF", 0, 30],
    ["SF", 60, 30],
    ["SF", 0, 0], // would be -30, held at the project start
  ] as const)("%s %s → b starts at %s", (type, lag, start) => {
    expect(base(type, lag)?.start).toBe(start);
  });

  it("takes the latest of several predecessors", () => {
    const r = schedule({
      projectStart: 0,
      tasks: [task("a", { durationMin: 10 }), task("b", { durationMin: 50 }), task("c", { durationMin: 5 })],
      deps: [dep("a", "c"), dep("b", "c")],
    });
    expect(at(r, "c").start).toBe(50);
  });
});

describe("schedule — summaries", () => {
  it("a link into a summary constrains all its leaves", () => {
    const r = schedule({
      projectStart: 0,
      tasks: [
        task("x", { durationMin: 30 }),
        task("s"),
        task("s1", { parentId: "s", durationMin: 10 }),
        task("s2", { parentId: "s", durationMin: 20 }),
      ],
      deps: [dep("x", "s")],
    });
    expect([at(r, "s1").start, at(r, "s2").start, at(r, "s").end]).toEqual([30, 30, 50]);
  });

  it("a link out of a summary uses its rolled-up end", () => {
    const r = schedule({
      projectStart: 0,
      tasks: [
        task("s"),
        task("s1", { parentId: "s", durationMin: 10 }),
        task("s2", { parentId: "s", durationMin: 45 }),
        task("y", { durationMin: 5 }),
      ],
      deps: [dep("s", "y")],
    });
    expect(at(r, "y").start).toBe(45);
    expect(at(r, "s1").slack).toBe(35);
    expect(at(r, "s2").critical).toBe(true);
  });

  it("start-type links out of a summary only bind the children that start with it", () => {
    const r = schedule({
      projectStart: 0,
      tasks: [
        task("s"),
        task("s1", { parentId: "s", durationMin: 10 }),
        task("s2", { parentId: "s", durationMin: 10, pinnedStart: 20 }),
        task("y", { durationMin: 100 }),
      ],
      deps: [dep("s", "y", "SS")],
    });
    expect(at(r, "y").start).toBe(0);
    expect(at(r, "s1").critical).toBe(true);
    expect(at(r, "s2").slack).toBe(70); // only bound by the project finish (100)
  });
});

describe("schedule — manual tasks", () => {
  it("keeps the pinned start and reports broken links", () => {
    const r = schedule({
      projectStart: 0,
      tasks: [task("a", { durationMin: 30 }), task("b", { durationMin: 10, mode: "manual", pinnedStart: 10 })],
      deps: [dep("a", "b")],
    });
    expect(at(r, "b").start).toBe(10);
    expect(r.violations).toEqual([
      { depId: "a>b", predId: "a", taskId: "b", type: "FS", allowedStart: 30, actualStart: 10, by: 20 },
    ]);
  });

  it("without a pin behaves like auto", () => {
    const r = schedule({
      projectStart: 0,
      tasks: [task("a", { durationMin: 30 }), task("b", { durationMin: 10, mode: "manual" })],
      deps: [dep("a", "b")],
    });
    expect(at(r, "b").start).toBe(30);
    expect(r.violations).toEqual([]);
  });

  it("an unscheduled task (manual, no pin) is never an overlap", () => {
    const r = schedule({
      projectStart: 0,
      tasks: [
        task("a", { durationMin: 30, assigneeId: "me" }),
        task("b", { durationMin: 30, assigneeId: "me", mode: "manual" }),
        task("c", { durationMin: 30, assigneeId: "me", mode: "manual", pinnedStart: 10 }),
      ],
      deps: [],
    });
    expect(isUnscheduled({ mode: "manual", pinnedStart: null })).toBe(true);
    expect(r.overlaps.map((o) => [o.a, o.b])).toEqual([["a", "c"]]);
  });

  it("an auto task's pin means 'start no earlier than'", () => {
    const r = schedule({ projectStart: 0, tasks: [task("a", { durationMin: 5, pinnedStart: 100 })], deps: [] });
    expect(at(r, "a").start).toBe(100);
  });
});

describe("schedule — cycles", () => {
  it("throws CycleError with the tasks involved", () => {
    const tasks = [task("a", { durationMin: 1 }), task("b", { durationMin: 1 }), task("c", { durationMin: 1 })];
    expect(() => schedule({ projectStart: 0, tasks, deps: [dep("a", "b"), dep("b", "a")] })).toThrow(CycleError);
    try {
      schedule({ projectStart: 0, tasks, deps: [dep("a", "b"), dep("b", "a")] });
    } catch (e) {
      expect((e as CycleError).taskIds.sort()).toEqual(["a", "b"]);
    }
  });

  it("a summary cannot link to its own child", () => {
    const tasks = [task("s"), task("s1", { parentId: "s", durationMin: 5 })];
    expect(linkCycle(tasks, [], dep("s", "s1"))).not.toBeNull();
    expect(linkCycle(tasks, [], dep("s1", "s"))).not.toBeNull();
  });

  it("linkCycle allows fine links", () => {
    const tasks = [task("a", { durationMin: 1 }), task("b", { durationMin: 1 })];
    expect(linkCycle(tasks, [dep("a", "b")], dep("a", "b", "SS"))).toBeNull();
  });
});

describe("schedule — misc", () => {
  it("handles an empty project and ignores links to missing tasks", () => {
    const r = schedule({ projectStart: 42, tasks: [], deps: [dep("x", "y")] });
    expect(r.finish).toBe(42);
    expect(r.times.size).toBe(0);
  });

  it("reports only the tasks whose cached times changed", () => {
    const w = weekend();
    const r = schedule(w);
    const cached = w.tasks.map((t) => {
      const tt = r.times.get(t.id);
      return t.id === "soup" ? t : { ...t, start: tt?.start ?? null, end: tt?.end ?? null };
    });
    expect(changedTimes(cached, r)).toEqual([{ id: "soup", start: hm(11, 10), end: hm(12) }]);
  });

  it("is fast enough for 2 000 tasks", () => {
    const tasks: SchedTask[] = [];
    const deps: SchedDep[] = [];
    for (let i = 0; i < 2000; i++) {
      tasks.push(task(`t${i}`, { durationMin: 10, parentId: i % 50 === 0 ? null : `t${i - (i % 50)}` }));
      if (i % 50 > 1) deps.push(dep(`t${i - 1}`, `t${i}`));
    }
    const t0 = Date.now();
    schedule({ projectStart: 0, tasks, deps });
    expect(Date.now() - t0).toBeLessThan(200);
  });
});

describe("optional tasks", () => {
  const base = {
    parentId: null,
    kind: "task" as const,
    mode: "auto" as const,
    pinnedStart: null,
    assigneeId: null,
    start: null,
    end: null,
  };
  const tasks = [
    { ...base, id: "a", sort: "a0", durationMin: 30 },
    { ...base, id: "b", sort: "a1", durationMin: 60 },
    { ...base, id: "c", sort: "a2", durationMin: 15 },
  ];
  const deps = [
    { id: "d1", predId: "a", succId: "b", type: "FS" as const, lagMin: 0 },
    { id: "d2", predId: "b", succId: "c", type: "FS" as const, lagMin: 0 },
  ];
  it("counts an optional task until it's skipped; then its successors wait only for its predecessors", () => {
    expect(schedule({ projectStart: 0, tasks, deps }).times.get("c")?.start).toBe(90);
    const skipped = tasks.map((t) => (t.id === "b" ? { ...t, skipped: true } : t));
    const r = schedule({ projectStart: 0, tasks: skipped, deps });
    expect(r.times.get("b")).toMatchObject({ start: 30, end: 30 });
    expect(r.times.get("c")?.start).toBe(30);
    expect(r.finish).toBe(45);
  });
});
