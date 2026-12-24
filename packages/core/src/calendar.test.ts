import { describe, expect, it } from "vitest";
import { addLocalDays, layoutLanes, localDays, monthGrid, startOfLocalMonth, startOfLocalWeek } from "./calendar";
import { formatLocal, parseLocal } from "./time";

const SH = "Asia/Shanghai";
const NY = "America/New_York";
const at = (s: string, tz = SH) => parseLocal(s, tz) as number;
const fmt = (t: number, tz = SH) => formatLocal(t, tz);

describe("local day arithmetic", () => {
  it("moves by days, weeks and months", () => {
    expect(fmt(addLocalDays(at("2026-12-12 15:30"), 1, SH))).toBe("2026-12-13 00:00");
    expect(fmt(addLocalDays(at("2026-12-31 08:00"), 1, SH))).toBe("2027-01-01 00:00");
    expect(fmt(startOfLocalWeek(at("2026-12-12 09:00"), SH))).toBe("2026-12-07 00:00"); // Sat → Mon
    expect(fmt(startOfLocalWeek(at("2026-12-13 09:00"), SH))).toBe("2026-12-07 00:00"); // Sun → Mon
    expect(fmt(startOfLocalMonth(at("2026-12-12 09:00"), SH, 1))).toBe("2027-01-01 00:00");
    expect(fmt(startOfLocalMonth(at("2027-01-05 09:00"), SH, -1))).toBe("2026-12-01 00:00");
  });

  it("keeps midnight across DST changes", () => {
    const d = addLocalDays(at("2026-03-07 12:00", NY), 1, NY); // DST starts 8 Mar
    expect(fmt(d, NY)).toBe("2026-03-08 00:00");
    const next = addLocalDays(d, 1, NY);
    expect(fmt(next, NY)).toBe("2026-03-09 00:00");
    expect(next - d).toBe(23 * 60);
  });

  it("lists days and a six-week month grid", () => {
    expect(localDays(at("2026-12-12 09:00"), at("2026-12-14 01:00"), SH).map((d) => fmt(d))).toEqual([
      "2026-12-12 00:00",
      "2026-12-13 00:00",
      "2026-12-14 00:00",
    ]);
    const g = monthGrid(at("2026-12-12 09:00"), SH);
    expect(g).toHaveLength(6);
    expect(fmt(g[0]?.[0] ?? 0)).toBe("2026-11-30 00:00");
    expect(fmt(g[5]?.[6] ?? 0)).toBe("2027-01-10 00:00");
  });
});

describe("layoutLanes", () => {
  it("puts overlapping events side by side and shares the lane count in a cluster", () => {
    const l = layoutLanes([
      { id: "sweep", start: 540, end: 570 },
      { id: "laundry", start: 540, end: 620 },
      { id: "mop", start: 570, end: 590 },
      { id: "read", start: 700, end: 760 },
    ]);
    expect(l.get("laundry")).toEqual({ lane: 0, lanes: 2 });
    expect(l.get("sweep")).toEqual({ lane: 1, lanes: 2 });
    expect(l.get("mop")).toEqual({ lane: 1, lanes: 2 });
    expect(l.get("read")).toEqual({ lane: 0, lanes: 1 });
  });

  it("gives zero-length events room", () => {
    const l = layoutLanes([
      { id: "m", start: 600, end: 600 },
      { id: "t", start: 605, end: 640 },
    ]);
    expect(l.get("m")?.lanes).toBe(2);
  });
});
