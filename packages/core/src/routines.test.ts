import { describe, expect, it } from "vitest";
import {
  allDays,
  dayOn,
  daysOverlapping,
  dayTaskFor,
  findDay,
  isVirtual,
  parseVirtualId,
  partition,
  routineDays,
  routineIcs,
  routineUpkeep,
  splitRoutine,
  storeDay,
  templateFor,
  templatePatch,
  virtualId,
} from "./routines";
import { formatLocal, zonedEpoch } from "./time";
import type { Dependency, Task } from "./types";

const SH = "Asia/Shanghai";
const at = (y: number, m: number, d: number, h = 0, mi = 0) => zonedEpoch(y, m, d, h, mi, SH);
const hm = (t: number) => formatLocal(t, SH).slice(5);

const task = (over: Partial<Task>): Task => ({
  id: "x",
  projectId: "p",
  parentId: null,
  key: null,
  sort: "a0",
  name: "x",
  kind: "task",
  mode: "auto",
  durationMin: 30,
  pinnedStart: null,
  assigneeId: null,
  assigneeIds: [],
  tagIds: [],
  notes: "",
  doneAt: null,
  repeat: null,
  repeatThrough: null,
  repeatUntil: null,
  skipDates: [],
  checklist: [],
  anytime: false,
  optional: false,
  skipped: false,
  occurrenceOf: null,
  occursOn: null,
  start: null,
  end: null,
  ...over,
});

// 早餐 at 09:00 every day: buy (30m, Alex) then cook (30m), cooking after buying.
const breakfast = task({
  id: "bf",
  name: "早餐",
  mode: "manual",
  pinnedStart: at(2026, 12, 9, 9, 0),
  durationMin: 60,
  repeat: "daily",
  checklist: [{ text: "碗", done: true }],
});
const buy = task({ id: "buy", parentId: "bf", sort: "a0", name: "买菜", assigneeId: "alex" });
const cook = task({ id: "cook", parentId: "bf", sort: "a1", name: "做饭" });
const deps: Dependency[] = [{ id: "d1", projectId: "p", predId: "buy", succId: "cook", type: "FS", lagMin: 0 }];
const plain = task({ id: "plain", name: "Plan task" });

describe("partition", () => {
  it("separates the plan from routines, their parts and stored days", () => {
    const stored = task({ id: "s1", occurrenceOf: "bf", occursOn: "2026-12-10", mode: "manual" });
    const storedPart = task({ id: "s1a", parentId: "s1", name: "买菜" });
    const p = partition([breakfast, buy, cook, plain, stored, storedPart]);
    expect(p.plan.map((t) => t.id)).toEqual(["plain"]);
    expect(p.routines.map((t) => t.id)).toEqual(["bf"]);
    expect(p.parts.get("bf")?.map((t) => t.id)).toEqual(["buy", "cook"]);
    expect(
      p.stored
        .get("bf")
        ?.get("2026-12-10")
        ?.map((t) => t.id),
    ).toEqual(["s1", "s1a"]);
  });

  it("a routine inside another keeps its own rule and days", () => {
    const laundry = task({
      id: "ld",
      parentId: "bf",
      sort: "a9",
      name: "洗衣服",
      mode: "manual",
      repeat: "every 5d",
      pinnedStart: at(2026, 12, 9, 9, 0),
    });
    const p = partition([breakfast, buy, cook, laundry]);
    expect(p.routines.map((t) => t.id)).toEqual(["bf", "ld"]);
    expect(p.parts.get("bf")?.map((t) => t.id)).toEqual(["buy", "cook"]);
    expect(p.plan).toEqual([]);
    const days = allDays([breakfast, buy, cook, laundry], deps, at(2026, 12, 9), at(2026, 12, 15), SH);
    expect(days.filter((d) => d.routine.id === "ld").map((d) => d.date)).toEqual(["2026-12-09", "2026-12-14"]);
  });
});

describe("routineDays", () => {
  const tasks = [breakfast, buy, cook, plain];

  it("computes each day from the template: parts scheduled in order, checklist unticked", () => {
    const days = allDays(tasks, deps, at(2026, 12, 9), at(2026, 12, 11), SH);
    expect(days.map((d) => [d.date, d.stored])).toEqual([
      ["2026-12-09", false],
      ["2026-12-10", false],
    ]);
    const d = days[1];
    if (!d) throw new Error("no day");
    expect(d.root.id).toBe(virtualId("bf", "2026-12-10"));
    expect(d.root.checklist).toEqual([{ text: "碗", done: false }]);
    expect(d.tasks.map((t) => [t.name, hm(d.times.get(t.id)?.start ?? 0), hm(d.times.get(t.id)?.end ?? 0)])).toEqual([
      ["早餐", "12-10 09:00", "12-10 10:00"],
      ["买菜", "12-10 09:00", "12-10 09:30"],
      ["做饭", "12-10 09:30", "12-10 10:00"],
    ]);
    expect(d.tasks[1]?.assigneeId).toBe("alex");
    expect(d.deps).toEqual([
      expect.objectContaining({ predId: virtualId("buy", "2026-12-10"), succId: virtualId("cook", "2026-12-10") }),
    ]);
  });

  it("a day lasts the routine's own duration; parts may end before it or run past it", () => {
    const len = (min: number) => {
      const t2 = tasks.map((t) => (t.id === "bf" ? { ...t, durationMin: min } : t));
      const d = allDays(t2, deps, at(2026, 12, 10), at(2026, 12, 11), SH)[0];
      if (!d) throw new Error("no day");
      const tt = d.times.get(d.root.id);
      return [hm(tt?.start ?? 0), hm(tt?.end ?? 0)];
    };
    expect(len(90)).toEqual(["12-10 09:00", "12-10 10:30"]); // parts end at 10:00, inside it
    expect(len(30)).toEqual(["12-10 09:00", "12-10 09:30"]); // 做饭 runs past it, to 10:00
  });

  it("nothing before the first day; skips skipped days; stops after the end date", () => {
    const r = { ...breakfast, skipDates: ["2026-12-11"], repeatUntil: "2026-12-12" };
    const days = allDays([r, buy, cook], deps, at(2026, 12, 7), at(2026, 12, 20), SH);
    expect(days.map((d) => d.date)).toEqual(["2026-12-09", "2026-12-10", "2026-12-12"]);
  });

  it("uses the stored day where there is one, with its own changes", () => {
    const stored = task({
      id: "s1",
      name: "早餐 (late)",
      occurrenceOf: "bf",
      occursOn: "2026-12-10",
      mode: "manual",
      pinnedStart: at(2026, 12, 10, 10, 0),
      durationMin: 45,
      doneAt: at(2026, 12, 10, 11, 0),
    });
    const p = partition([...tasks, stored]);
    const days = routineDays(breakfast, p, deps, at(2026, 12, 10), at(2026, 12, 11), SH);
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ stored: true, date: "2026-12-10" });
    expect(hm(days[0]?.times.get("s1")?.start ?? 0)).toBe("12-10 10:00");
  });

  it("a part with a fixed start keeps its offset from the day's start", () => {
    const nap = task({
      id: "nap",
      parentId: "bf",
      sort: "a2",
      name: "nap",
      mode: "manual",
      pinnedStart: at(2026, 12, 9, 13, 0),
    });
    const d = dayOn([breakfast, buy, cook, nap], deps, "bf", "2026-12-12", SH);
    expect(hm(d?.times.get(virtualId("nap", "2026-12-12"))?.start ?? 0)).toBe("12-12 13:00");
    expect(dayOn([breakfast], [], "bf", "2026-12-08", SH)).toBeNull(); // before the first day
  });
});

describe("storeDay", () => {
  it("gives the day and its parts record ids, marks the root and copies links", () => {
    const d = dayOn([breakfast, buy, cook], deps, "bf", "2026-12-10", SH);
    if (!d) throw new Error("no day");
    let n = 0;
    const out = storeDay(d, () => `id${++n}`);
    expect(out.tasks.map((t) => [t.id, t.parentId, t.name, t.occurrenceOf, t.occursOn])).toEqual([
      ["id1", null, "早餐", "bf", "2026-12-10"],
      ["id2", "id1", "买菜", null, null],
      ["id3", "id1", "做饭", null, null],
    ]);
    expect(out.deps).toEqual([expect.objectContaining({ predId: "id2", succId: "id3" })]);
    expect(out.tasks.every((t) => !isVirtual(t.id))).toBe(true);
    expect(parseVirtualId(virtualId("bf", "2026-12-10"))).toEqual({ sourceId: "bf", date: "2026-12-10" });
  });
});

describe("routineIcs", () => {
  it("writes the rule as RRULE with a local DTSTART", () => {
    expect(routineIcs(breakfast, SH)).toEqual({ rrule: "FREQ=DAILY", dtstart: "20261209T090000" });
    expect(routineIcs({ ...breakfast, repeat: "every 5d", repeatUntil: "2027-01-31" }, SH)?.rrule).toBe(
      "FREQ=DAILY;INTERVAL=5;UNTIL=20270131T235959",
    );
    expect(routineIcs({ ...breakfast, repeat: "mon,wed" }, SH)?.rrule).toBe("FREQ=WEEKLY;BYDAY=MO,WE");
    expect(routineIcs({ ...breakfast, repeat: "weekly" }, SH)?.rrule).toBe("FREQ=WEEKLY;BYDAY=WE"); // 9 Dec is a Wednesday
    expect(routineIcs({ ...breakfast, repeat: "monthly", pinnedStart: at(2027, 1, 31, 9, 0) }, SH)?.rrule).toBe(
      "FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1",
    );
  });
});

describe("routineUpkeep", () => {
  it("lists routines whose feed rule changed and stored days without a date", () => {
    const fresh = { ...breakfast, icsRrule: "FREQ=DAILY", icsDtstart: "20261209T090000" };
    const old = task({ id: "s9", occurrenceOf: "bf", occursOn: null, pinnedStart: at(2026, 12, 10, 9, 0) });
    expect(routineUpkeep([fresh, old], SH)).toEqual([{ id: "s9", occursOn: "2026-12-10" }]);
    expect(routineUpkeep([{ ...fresh, repeat: "weekly" }], SH)).toEqual([
      { id: "bf", icsRrule: "FREQ=WEEKLY;BYDAY=WE", icsDtstart: "20261209T090000" },
    ]);
  });
});

describe("dayTaskFor / templateFor / findDay", () => {
  it("maps template tasks to a day's tasks and back, computed or stored", () => {
    const parts = [buy, cook];
    const v = dayOn([breakfast, buy, cook], deps, "bf", "2026-12-10", SH);
    if (!v) throw new Error("no day");
    expect(dayTaskFor(v, "cook", parts)?.id).toBe(virtualId("cook", "2026-12-10"));
    expect(templateFor(v, virtualId("cook", "2026-12-10"), parts)).toBe("cook");

    let n = 0;
    const saved = storeDay(v, () => `id${++n}`);
    const all = [breakfast, buy, cook, ...saved.tasks];
    const s = dayOn(all, [...deps, ...saved.deps], "bf", "2026-12-10", SH);
    if (!s) throw new Error("no day");
    expect(s.stored).toBe(true);
    expect(dayTaskFor(s, "cook", parts)?.id).toBe("id3");
    expect(templateFor(s, "id3", parts)).toBe("cook");

    expect(findDay(all, deps, "id3", SH)?.task.name).toBe("做饭");
    expect(findDay(all, deps, virtualId("buy", "2026-12-12"), SH)?.day.date).toBe("2026-12-12");
    expect(findDay(all, deps, "buy", SH)).toBeNull(); // a template part isn't a day
  });
});

describe("splitRoutine / templatePatch", () => {
  it("ends the routine the day before and copies it, with parts, links and later stored days", () => {
    const stored = task({ id: "s12", occurrenceOf: "bf", occursOn: "2026-12-12", mode: "manual" });
    let n = 0;
    const out = splitRoutine([breakfast, buy, cook, stored], deps, "bf", "2026-12-11", SH, () => `n${++n}`, "a5");
    expect(out.create.map((t) => [t.id, t.name, t.parentId, t.sort])).toEqual([
      ["n1", "早餐", null, "a5"],
      ["n2", "买菜", "n1", "a0"],
      ["n3", "做饭", "n1", "a1"],
    ]);
    expect(hm(out.create[0]?.pinnedStart ?? 0)).toBe("12-11 09:00");
    expect(out.createDeps).toEqual([expect.objectContaining({ predId: "n2", succId: "n3" })]);
    expect(out.updates).toEqual([
      { id: "bf", patch: { repeatUntil: "2026-12-10" } },
      { id: "s12", patch: { occurrenceOf: "n1" } },
    ]);
  });

  it("keeps the template's first date when its time moves", () => {
    const p = templatePatch(breakfast, { pinnedStart: at(2026, 12, 15, 8, 15) }, SH);
    expect(hm(p.pinnedStart ?? 0)).toBe("12-09 08:15");
  });
});

describe("days overlapping a range", () => {
  it("includes a night routine that started the evening before", () => {
    const sleep = task({
      id: "sleep",
      name: "睡觉",
      repeat: "daily",
      mode: "manual",
      pinnedStart: at(2026, 12, 9, 20, 30),
      durationMin: 630,
    });
    const from = at(2026, 12, 10);
    const to = at(2026, 12, 11);
    expect(allDays([sleep], [], from, to, SH).map((d) => d.date)).toEqual(["2026-12-10"]);
    expect(daysOverlapping([sleep], [], from, to, SH).map((d) => d.date)).toEqual(["2026-12-09", "2026-12-10"]);
  });
});
