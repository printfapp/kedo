import { describe, expect, it } from "vitest";
import { formatLocal, localParts, parseClock, parseLocal, startOfLocalDay, tzOffset, zonedEpoch } from "./time";

const min = (iso: string) => Date.parse(iso) / 60000;

describe("time zones", () => {
  it("converts wall time to epoch minutes", () => {
    expect(zonedEpoch(2026, 12, 12, 9, 0, "Asia/Shanghai")).toBe(min("2026-12-12T01:00:00Z"));
    expect(zonedEpoch(2026, 12, 12, 9, 0, "UTC")).toBe(min("2026-12-12T09:00:00Z"));
  });

  it("handles DST (America/New_York)", () => {
    expect(tzOffset(min("2026-07-01T12:00:00Z"), "America/New_York")).toBe(-240);
    expect(tzOffset(min("2026-12-01T12:00:00Z"), "America/New_York")).toBe(-300);
    // 2026-03-08 02:30 does not exist; resolves forward to 03:30 EDT.
    const t = zonedEpoch(2026, 3, 8, 2, 30, "America/New_York");
    expect(formatLocal(t, "America/New_York")).toBe("2026-03-08 03:30");
    // 2026-11-01 01:30 happens twice; picks the first (EDT).
    expect(zonedEpoch(2026, 11, 1, 1, 30, "America/New_York")).toBe(min("2026-11-01T05:30:00Z"));
    // Same rules east of UTC (Europe/Berlin, spring gap at 02:00).
    expect(formatLocal(zonedEpoch(2026, 3, 29, 2, 30, "Europe/Berlin"), "Europe/Berlin")).toBe("2026-03-29 03:30");
  });

  it("reads local parts incl. weekday", () => {
    const p = localParts(min("2026-12-12T01:30:00Z"), "Asia/Shanghai");
    expect(p).toEqual({ year: 2026, month: 12, day: 12, hour: 9, minute: 30, weekday: 6 });
  });

  it("finds the start of the local day", () => {
    expect(startOfLocalDay(min("2026-12-12T01:30:00Z"), "Asia/Shanghai")).toBe(min("2026-12-11T16:00:00Z"));
  });

  it("parses clock and local datetime text", () => {
    expect(parseClock("9:30")).toBe(570);
    expect(parseClock("24:00")).toBeNull();
    expect(parseLocal("2026-12-12 09:30", "Asia/Shanghai")).toBe(min("2026-12-12T01:30:00Z"));
    expect(parseLocal("2026-12-12", "UTC")).toBe(min("2026-12-12T00:00:00Z"));
    expect(parseLocal("12/12/2026", "UTC")).toBeNull();
  });
});
