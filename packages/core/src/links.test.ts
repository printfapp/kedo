import { describe, expect, it } from "vitest";
import { insertIntoLink, linksAfterDelete } from "./links";

const dep = (predId: string, succId: string, lagMin = 0, type: "FS" | "SS" = "FS") => ({
  predId,
  succId,
  type,
  lagMin,
});

describe("linksAfterDelete", () => {
  it("reconnects A → C when B goes, adding the lags", () => {
    expect(linksAfterDelete([dep("A", "B", 10), dep("B", "C", 5)], new Set(["B"]))).toEqual({
      create: [{ predId: "A", succId: "C", type: "FS", lagMin: 15 }],
      orphans: [],
    });
  });
  it("goes through several deleted tasks, and keeps the link type into C", () => {
    const r = linksAfterDelete([dep("A", "B"), dep("B", "C"), dep("C", "D", 0, "SS")], new Set(["B", "C"]));
    expect(r.create).toEqual([{ predId: "A", succId: "D", type: "SS", lagMin: 0 }]);
  });
  it("leaves orphans when the deleted task waited for nothing", () => {
    expect(linksAfterDelete([dep("B", "C")], new Set(["B"]))).toEqual({ create: [], orphans: ["C"] });
  });
  it("isn't an orphan when it still waits for something else, and makes no duplicate", () => {
    const r = linksAfterDelete([dep("B", "C"), dep("X", "C"), dep("A", "B"), dep("A", "C")], new Set(["B"]));
    expect(r).toEqual({ create: [], orphans: [] });
  });
});

describe("insertIntoLink", () => {
  it("puts the task in front of B, the lag staying before B", () => {
    expect(insertIntoLink(dep("A", "B", 2880, "SS"), "N")).toEqual([
      { predId: "A", succId: "N", type: "FS", lagMin: 0 },
      { predId: "N", succId: "B", type: "SS", lagMin: 2880 },
    ]);
  });
});
