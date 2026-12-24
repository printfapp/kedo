import { describe, expect, it } from "vitest";
import { dueReminders, type ReminderTask } from "./reminders";
import type { Tracker } from "./types";

const task = (
  id: string,
  start: number,
  remindMin: number | null,
  extra: Partial<ReminderTask> = {},
): ReminderTask => ({
  id,
  projectId: "p",
  name: id,
  start,
  remindMin,
  done: false,
  assigneeIds: [],
  ...extra,
});
const feed: Tracker = {
  id: "f",
  name: "Feed",
  icon: "🍼",
  kind: "either",
  unit: "ml",
  fields: [],
  personId: null,
  sort: 1,
  remindAfterMin: 180,
};

describe("dueReminders", () => {
  const now = 1000;
  it("a task's: before its start, not done, not passed, by `until`, soonest first", () => {
    const r = dueReminders({
      tasks: [
        task("dentist", 1100, 15),
        task("call", 1030, 0),
        task("none", 1050, null),
        task("done", 1200, 15, { done: true }),
        task("passed", 1010, 15),
        task("later", 5000, 15), // due at 4985: after `until`
      ],
      trackers: [],
      entries: [],
      now,
      until: now + 2880,
      person: null,
    });
    expect(r.map((x) => [x.kind === "task" && x.taskId, x.at])).toEqual([
      ["call", 1030],
      ["dentist", 1085],
    ]);
  });

  it("for a person: theirs and nobody's", () => {
    const r = dueReminders({
      tasks: [
        task("mine", 1100, 0, { assigneeIds: ["mama"] }),
        task("his", 1100, 0, { assigneeIds: ["baba"] }),
        task("anyone", 1100, 0),
      ],
      trackers: [],
      entries: [],
      now,
      until: 2000,
      person: "mama",
    });
    expect(r.map((x) => x.kind === "task" && x.taskId)).toEqual(["mine", "anyone"]);
  });

  it("a tracker's: after its last entry; none before the first, none once passed", () => {
    const base = { tasks: [], trackers: [feed], now, until: 2000, person: null };
    expect(
      dueReminders({
        ...base,
        entries: [
          { trackerId: "f", at: 800 },
          { trackerId: "f", at: 900 },
        ],
      }),
    ).toMatchObject([{ kind: "tracker", at: 1080, last: 900 }]);
    expect(dueReminders({ ...base, entries: [] })).toEqual([]);
    expect(dueReminders({ ...base, entries: [{ trackerId: "f", at: 700 }] })).toEqual([]);
  });
});
