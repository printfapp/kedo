import { describe, expect, it } from "vitest";
import { dayDelta, shiftDate, shiftDays, shiftProject } from "./shift";
import { formatLocal, zonedEpoch } from "./time";
import type { Task, TimeLog } from "./types";

const TZ = "Asia/Shanghai";
const at = (d: number, h: number, m = 0) => zonedEpoch(2026, 12, d, h, m, TZ);
const base = {
  projectId: "p",
  parentId: null,
  key: null,
  sort: "a0",
  kind: "task" as const,
  mode: "manual" as const,
  durationMin: 30,
  pinnedStart: null,
  assigneeIds: [],
  assigneeId: null,
  tagIds: [],
  notes: "",
  doneAt: null,
  repeat: null,
  repeatThrough: null,
  repeatUntil: null,
  skipDates: [],
  occurrenceOf: null,
  occursOn: null,
  checklist: [],
  anytime: false,
  optional: false,
  skipped: false,
  start: null,
  end: null,
};
const task = (o: Partial<Task> & { id: string; name: string }): Task => ({ ...base, ...o });

describe("shifting by days", () => {
  it("keeps the time of day, across months and DST", () => {
    expect(formatLocal(shiftDays(at(31, 11, 45), 1, TZ), TZ)).toBe("2027-01-01 11:45");
    const ny = zonedEpoch(2026, 3, 7, 9, 0, "America/New_York");
    expect(formatLocal(shiftDays(ny, 1, "America/New_York"), "America/New_York")).toBe("2026-03-08 09:00");
    expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(dayDelta(at(9, 23, 30), at(10, 0, 30), TZ)).toBe(1);
  });

  const lunch = task({ id: "lunch", name: "午饭", pinnedStart: at(9, 11, 45), doneAt: at(9, 12, 30) });
  const wake = task({
    id: "wake",
    name: "起床",
    pinnedStart: at(9, 7, 30),
    repeat: "daily",
    skipDates: ["2026-12-11"],
  });
  const day = task({ id: "d", name: "起床", pinnedStart: at(9, 7, 30), occurrenceOf: "wake", occursOn: "2026-12-09" });
  const log: TimeLog = {
    id: "l",
    taskId: "lunch",
    personId: null,
    startedAt: at(9, 11, 45),
    endedAt: at(9, 12, 15),
    note: "",
  } as TimeLog;

  it("moves fixed starts only, by default", () => {
    const r = shiftProject([lunch, wake, day], [log], 1, TZ, { fixed: true, history: false });
    expect(
      r.tasks.map((x) => [x.id, x.patch.pinnedStart && formatLocal(x.patch.pinnedStart, TZ), x.patch.doneAt]),
    ).toEqual([
      ["lunch", "2026-12-10 11:45", undefined],
      ["wake", "2026-12-10 07:30", undefined],
    ]);
    expect(r.logs).toEqual([]);
  });

  it("moves what already happened when asked", () => {
    const r = shiftProject([lunch, wake, day], [log], 1, TZ, { fixed: false, history: true });
    const p = new Map(r.tasks.map((x) => [x.id, x.patch]));
    expect(formatLocal(p.get("lunch")?.doneAt ?? 0, TZ)).toBe("2026-12-10 12:30");
    expect(p.get("lunch")?.pinnedStart).toBeUndefined();
    expect(p.get("d")?.occursOn).toBe("2026-12-10");
    expect(p.get("wake")?.skipDates).toEqual(["2026-12-12"]);
    expect(formatLocal(r.logs[0]?.startedAt ?? 0, TZ)).toBe("2026-12-10 11:45");
  });
});
