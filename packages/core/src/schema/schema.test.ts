// The workspace schema's own rules: a schema change
// needs a new file version, and how objects become server records and back.
import { describe, expect, it } from "vitest";
import { ALL, entries, people, projects, tasks } from "./collections";
import { applyPatch, blank, fromRecord, referencesTo, toRecord } from "./define";
import { FILE_VERSION, FINGERPRINTS, schemaFingerprint, UPGRADES, upgrade } from "./upgrades";

describe("file versions", () => {
  it("has a new file version for every schema change", () => {
    const now = schemaFingerprint();
    expect(
      FINGERPRINTS[FILE_VERSION],
      `The schema changed (fingerprint ${now}). Give .kedo files a new version in schema/upgrades.ts: ` +
        `FILE_VERSION + 1, FINGERPRINTS[new] = "${now}", and an UPGRADES step if old data needs one. ` +
        "Then change the server's collections the same way.",
    ).toBe(now);
  });

  it("brings an older file up to date, step by step", () => {
    const doc = upgrade({ version: FILE_VERSION, projects: [] });
    expect(doc.version).toBe(FILE_VERSION);
    for (const v of Object.keys(UPGRADES).map(Number)) expect(v).toBeLessThan(FILE_VERSION);
  });

  it("2: marks a version 1 file's running timers (a task, no tracker, no end, no amount)", () => {
    const e = (x: object) => ({ taskId: "t", trackerId: null, end: null, amount: null, ...x });
    const doc = upgrade({
      version: 1,
      entries: [e({}), e({ amount: 2 }), e({ end: 5 }), e({ trackerId: "f" }), e({ taskId: null })],
    });
    expect((doc.entries as { running: boolean }[]).map((x) => x.running)).toEqual([true, false, false, false, false]);
  });
});

describe("records", () => {
  it("reads empty as each field's default", () => {
    const t = fromRecord(tasks, { id: "t1", project: "p1", name: "T", sort: "a0" });
    expect(t).toMatchObject({
      id: "t1",
      projectId: "p1",
      parentId: null,
      key: null,
      kind: "task",
      mode: "auto",
      durationMin: 0,
      pinnedStart: null,
      assigneeIds: [],
      notes: "",
      checklist: [],
      anytime: false,
      planAmount: null,
      planUnit: "",
    });
    expect(fromRecord(projects, { id: "p", name: "P", timezone: "" })).toMatchObject({
      timezone: "UTC",
      defaultMode: "auto",
    });
    expect(fromRecord(people, { id: "x", name: "A" }).color).toBe("#888888");
  });

  it("writes only what a change says; null empties; dates as ISO", () => {
    expect(toRecord(tasks, { name: "T", pinnedStart: 29_000_000, parentId: null, notes: undefined })).toEqual({
      name: "T",
      pinned_start: new Date(29_000_000 * 60000).toISOString(),
      parent: "",
    });
    expect(toRecord(tasks, { assigneeIds: ["a", "b", "a"] })).toEqual({ assignees: ["a", "b"] });
  });

  it("keeps a reminder's minutes as a server does: none is 0, 0 minutes is 1", () => {
    expect(toRecord(tasks, { remindMin: null })).toEqual({ remind_min: 0 });
    expect(toRecord(tasks, { remindMin: 0 })).toEqual({ remind_min: 1 });
    expect(toRecord(tasks, { remindMin: 15 })).toEqual({ remind_min: 16 });
    const read = (v: unknown) => fromRecord(tasks, { id: "t", remind_min: v } as never).remindMin;
    expect([read(0), read(undefined), read(1), read(16)]).toEqual([null, null, 0, 15]);
  });

  it("keeps an amount as a server does: none is 0 with no unit, and clears the unit", () => {
    const e = blank(entries, "e1", { at: 10, amount: 120, unit: "ml" });
    expect(e).toMatchObject({ amount: 120, unit: "ml" });
    expect(applyPatch(entries, e, { amount: null })).toMatchObject({ amount: null, unit: "" });
    expect(applyPatch(entries, e, { amount: 0 })).toMatchObject({ amount: 0, unit: "ml" });
    expect(blank(entries, "e2", { at: 10, amount: 0 })).toMatchObject({ amount: null });
    const t = blank(tasks, "t", { projectId: "p", name: "T", sort: "a0", planAmount: 200, planUnit: "ml" });
    expect(applyPatch(tasks, t, { planAmount: null, planUnit: "ml" })).toMatchObject({
      planAmount: null,
      planUnit: "",
    });
  });

  it("round-trips every field of an object", () => {
    const t = blank(tasks, "t", {
      projectId: "p",
      name: "T",
      sort: "a0",
      key: "k",
      skipDates: ["2026-12-11"],
      checklist: [{ text: "x", done: true }],
      doneAt: 29_000_010,
      optional: true,
    });
    expect(fromRecord(tasks, { ...toRecord(tasks, t), id: "t" })).toEqual(t);
  });

  it("knows who points at a collection, and what a delete takes along", () => {
    const refs = referencesTo(ALL, "tasks").map(
      (r) => `${r.from.name}.${r.key}:${r.field.cascade ? "cascade" : "clear"}`,
    );
    expect(refs.sort()).toEqual([
      "dependencies.predId:cascade",
      "dependencies.succId:cascade",
      "entries.taskId:cascade",
      "tasks.occurrenceOf:cascade",
      "tasks.parentId:cascade",
    ]);
    expect(
      referencesTo(ALL, "trackers").map((r) => `${r.from.name}.${r.key}:${r.field.cascade ? "cascade" : "clear"}`),
    ).toEqual(["tasks.trackerId:clear", "entries.trackerId:clear"]);
  });
});
