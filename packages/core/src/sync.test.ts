import { describe, expect, it } from "vitest";
import { tasksToCsv, tasksToIcs, utf8Length } from "./export";
import { type PlanDoc, parsePlan, stringifyPlan } from "./plan";
import { schedule } from "./schedule";
import { diffPlan, projectToPlan, type Snapshot } from "./sync";
import type { Person, Tag, Task } from "./types";

const YAML = `kedo: 1
project: Weekend chores
start: 2026-12-12 09:00
timezone: Asia/Shanghai
tasks:
  - id: clean
    name: Clean house
    tasks:
      - { id: sweep, name: Sweep floor, dur: 30m, who: Me, tags: [chores] }
      - { id: mop, name: Mop floor, dur: 20m, who: Me, tags: [chores], after: sweep }
      - { id: wash, name: Laundry, dur: 1h20, who: Alex, tags: [chores] }
  - { id: read, name: Read book, dur: 1h, who: Me, at: "10:00" }
`;

const sortKeys = (n: number) => Array.from({ length: n }, (_, i) => `a${i}`);

function parse(text: string): PlanDoc {
  const { doc, issues } = parsePlan(text);
  if (!doc) throw new Error(JSON.stringify(issues));
  return doc;
}

/** A database snapshot holding exactly `doc` (ids "t-<key>"). */
function snapshotOf(doc: PlanDoc, opts: { keys?: boolean } = {}): Snapshot {
  const people: Person[] = doc.people.map((name) => ({
    id: `p-${name}`,
    name,
    color: "",
    userId: null,
    isSelf: name === "Me",
  }));
  const tags: Tag[] = doc.tags.map((name) => ({ id: `g-${name}`, name, color: "" }));
  const sorts = new Map<string, string>();
  const counts = new Map<string | null, number>();
  for (const t of doc.tasks) {
    const n = counts.get(t.parentKey) ?? 0;
    counts.set(t.parentKey, n + 1);
    sorts.set(t.key, `a${n}`);
  }
  const tasks: Task[] = doc.tasks.map((t) => ({
    id: `t-${t.key}`,
    projectId: "p1",
    parentId: t.parentKey ? `t-${t.parentKey}` : null,
    key: opts.keys === false ? null : t.key,
    sort: sorts.get(t.key) ?? "",
    name: t.name,
    kind: t.kind,
    mode: t.mode,
    durationMin: t.durationMin,
    pinnedStart: t.pinnedStart,
    assigneeIds: t.assignees.map((a) => `p-${a}`),
    assigneeId: t.assignees[0] ? `p-${t.assignees[0]}` : null,
    tagIds: t.tags.map((x) => `g-${x}`),
    notes: t.notes,
    doneAt: t.doneAt,
    repeat: t.repeat,
    repeatThrough: null,
    repeatUntil: null,
    skipDates: [],
    occurrenceOf: null,
    occursOn: null,
    checklist: t.checklist,
    anytime: t.anytime,
    optional: t.optional,
    skipped: t.skipped,
    start: null,
    end: null,
  }));
  return {
    project: doc.project,
    tasks,
    deps: doc.deps.map((d, i) => ({
      id: `d${i}`,
      projectId: "p1",
      predId: `t-${d.pred}`,
      succId: `t-${d.succ}`,
      type: d.type,
      lagMin: d.lagMin,
    })),
    people,
    tags,
  };
}

describe("projectToPlan", () => {
  it("exports a project back to the same YAML", () => {
    const doc = parse(YAML);
    const out = projectToPlan(snapshotOf(doc));
    expect(out.newKeys.size).toBe(0);
    expect(stringifyPlan(out.doc)).toBe(stringifyPlan(doc));
  });

  it("gives tasks without a key one from their name", () => {
    const out = projectToPlan(snapshotOf(parse(YAML), { keys: false }));
    expect([...out.newKeys.values()]).toEqual(["clean-house", "sweep-floor", "mop-floor", "laundry", "read-book"]);
    expect(out.doc.deps).toEqual([{ pred: "sweep-floor", succ: "mop-floor", type: "FS", lagMin: 0 }]);
  });
});

describe("diffPlan", () => {
  it("finds nothing to do when the file matches the project", () => {
    const doc = parse(YAML);
    expect(diffPlan(doc, snapshotOf(doc), sortKeys).empty).toBe(true);
  });

  it("lists creates, updates, deletes and link changes", () => {
    const snap = snapshotOf(parse(YAML));
    const edited = parse(
      YAML.replace(
        "dur: 20m, who: Me, tags: [chores], after: sweep",
        "dur: 25m, who: Alex, tags: [chores], after: ss:sweep",
      )
        .replace("      - { id: wash, name: Laundry, dur: 1h20, who: Alex, tags: [chores] }\n", "")
        .concat("  - { id: nap, name: Nap, dur: 1h, who: Baby, tags: [rest], after: read }\n"),
    );
    const d = diffPlan(edited, snap, sortKeys);
    expect(d.empty).toBe(false);
    expect(d.newPeople).toEqual(["Baby"]);
    expect(d.newTags).toEqual(["rest"]);
    expect(d.create.map((t) => [t.key, t.sort])).toEqual([["nap", "a2"]]);
    expect(d.update).toEqual([
      { id: "t-mop", task: expect.objectContaining({ durationMin: 25 }), changes: ["duration", "who → Alex"] },
    ]);
    expect(d.remove).toEqual([{ id: "t-wash", name: "Laundry" }]);
    expect(d.depsUpdate).toEqual([{ id: "d0", type: "SS", lagMin: 0 }]);
    expect(d.depsAdd).toEqual([{ pred: "read", succ: "nap", type: "FS", lagMin: 0 }]);
    expect(d.depsRemove).toEqual([]);
  });

  it("matches tasks that were never exported by name and parent", () => {
    const doc = parse(YAML);
    const d = diffPlan(doc, snapshotOf(doc, { keys: false }), sortKeys);
    expect(d.create).toEqual([]);
    expect(d.remove).toEqual([]);
    expect(d.update.every((u) => u.changes.join() === "id")).toBe(true);
    expect(d.update).toHaveLength(5);
  });

  it("reorders siblings and moves tasks between parents", () => {
    const snap = snapshotOf(parse(YAML));
    const moved = parse(`kedo: 1
project: Weekend chores
start: 2026-12-12 09:00
timezone: Asia/Shanghai
tasks:
  - id: clean
    name: Clean house
    tasks:
      - { id: mop, name: Mop floor, dur: 20m, who: Me, tags: [chores], after: sweep }
      - { id: sweep, name: Sweep floor, dur: 30m, who: Me, tags: [chores] }
  - { id: wash, name: Laundry, dur: 1h20, who: Alex, tags: [chores] }
  - { id: read, name: Read book, dur: 1h, who: Me, at: "10:00" }
`);
    const d = diffPlan(moved, snap, sortKeys);
    expect(Object.fromEntries(d.update.map((u) => [u.task.key, u.changes.join()]))).toEqual({
      mop: "order",
      sweep: "order",
      wash: "moved",
      read: "order",
    });
  });

  it("matches people and tags case-insensitively", () => {
    const doc = parse(
      YAML.replace("who: Alex", "who: alex").replace(
        "tags: [chores] }\n  - { id: read",
        "tags: [Chores] }\n  - { id: read",
      ),
    );
    const d = diffPlan(doc, snapshotOf(parse(YAML)), sortKeys);
    expect(d.newPeople).toEqual([]);
    expect(d.newTags).toEqual([]);
    expect(d.empty).toBe(true);
  });
});

describe("tasksToCsv / tasksToIcs", () => {
  const doc = parse(
    YAML.replace("  - { id: read", "  - { id: call, name: Call, dur: 15m, at: later }\n  - { id: read"),
  );
  const snap = snapshotOf(doc);
  const r = schedule({ projectStart: doc.project.startAt ?? 0, tasks: snap.tasks, deps: snap.deps });
  const wbs = new Map([
    ["t-clean", "1"],
    ["t-sweep", "1.1"],
    ["t-mop", "1.2"],
    ["t-wash", "1.3"],
    ["t-call", "2"],
    ["t-read", "3"],
  ]);
  const input = { ...snap, times: r.times, wbs, timezone: "Asia/Shanghai" };

  it("writes the grid as CSV", () => {
    const lines = tasksToCsv(input).split("\r\n");
    expect(lines[0]).toBe("WBS,Name,Start,End,Duration (min),Who,Tags,Scheduling,Predecessors,Done,Notes");
    expect(lines[1]).toBe("1,Clean house,2026-12-12 09:00,2026-12-12 10:20,80,,,summary,,,");
    expect(lines[3]).toBe("1.2,Mop floor,2026-12-12 09:30,2026-12-12 09:50,20,Me,chores,auto,1.1,,");
    expect(lines[5]).toBe("2,Call,,,15,,,later,,,");
    expect(lines[6]).toBe("3,Read book,2026-12-12 10:00,2026-12-12 11:00,60,Me,,manual,,,");
  });

  it("writes scheduled leaf tasks as ICS events", () => {
    const ics = tasksToIcs({ ...input, projectName: "Weekend chores", now: 0 });
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(4); // not the summary, not the Inbox task
    expect(ics).toContain(
      "UID:t-mop@kedo\r\nDTSTAMP:19700101T000000Z\r\nDTSTART:20261212T013000Z\r\nDTEND:20261212T015000Z\r\nSUMMARY:Mop floor\r\nDESCRIPTION:Who: Me\\nTags: #chores",
    );
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    for (const line of ics.split("\r\n")) expect(utf8Length(line)).toBeLessThanOrEqual(75);
  });

  it("folds long lines at 75 bytes without splitting characters", () => {
    const long = {
      ...input,
      tasks: input.tasks.map((t) => (t.id === "t-read" ? { ...t, name: "读书".repeat(40) } : t)),
    };
    const ics = tasksToIcs({ ...long, projectName: "x", now: 0 });
    const lines = ics.split("\r\n");
    for (const line of lines) expect(utf8Length(line)).toBeLessThanOrEqual(75);
    expect(ics.replace(/\r\n /g, "")).toContain(`SUMMARY:${"读书".repeat(40)}`);
  });
});
