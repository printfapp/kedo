import { describe, expect, it } from "vitest";
import { parsePlan, stringifyPlan } from "./plan";
import { describeRepeat, formatRepeat, occurrences, parseRepeat, type RepeatRule } from "./repeat";
import { formatLocal, zonedEpoch } from "./time";

const SH = "Asia/Shanghai";
const NY = "America/New_York";
const at = (y: number, m: number, d: number, h = 0, mi = 0, tz = SH) => zonedEpoch(y, m, d, h, mi, tz);
const fmt = (ts: number[], tz = SH) => ts.map((t) => formatLocal(t, tz));

describe("parseRepeat / formatRepeat", () => {
  const cases: [string, string][] = [
    ["daily", "daily"],
    ["Every day", "daily"],
    ["每天", "daily"],
    ["weekdays", "weekdays"],
    ["工作日", "weekdays"],
    ["weekly", "weekly"],
    ["每周", "weekly"],
    ["monthly", "monthly"],
    ["每月", "monthly"],
    ["every 5d", "every 5d"],
    ["5d", "every 5d"],
    ["every 5 days", "every 5d"],
    ["每5天", "every 5d"],
    ["每五天", "every 5d"],
    ["2w", "every 2w"],
    ["每两周", "every 2w"],
    ["every 3 months", "every 3m"],
    ["mon,wed,fri", "mon,wed,fri"],
    ["Fri mon", "mon,fri"],
    ["每周一三五", "mon,wed,fri"],
    ["1d", "daily"],
  ];
  for (const [input, out] of cases)
    it(`${input} → ${out}`, () => expect(formatRepeat(parseRepeat(input) as RepeatRule)).toBe(out));

  it("rejects nonsense", () => {
    for (const s of ["", "sometimes", "0d", "every", "mon,someday", "每"]) expect(parseRepeat(s)).toBeNull();
  });

  it("describes rules", () => {
    expect(describeRepeat(parseRepeat("5d") as RepeatRule)).toBe("every 5 days");
    expect(describeRepeat(parseRepeat("weekdays") as RepeatRule)).toBe("every weekday");
    expect(describeRepeat(parseRepeat("mon,thu") as RepeatRule)).toBe("every week on Mon, Thu");
  });
});

describe("occurrences", () => {
  const first = at(2026, 12, 9, 7, 30); // Wed
  const span = (rule: string, from: number, to: number, tz = SH, f = first) =>
    fmt(occurrences(f, parseRepeat(rule) as RepeatRule, from, to, tz), tz);

  it("daily, from the first day on, at the same clock time", () => {
    expect(span("daily", at(2026, 12, 7), at(2026, 12, 12))).toEqual([
      "2026-12-09 07:30",
      "2026-12-10 07:30",
      "2026-12-11 07:30",
    ]);
  });

  it("every 5 days counts from the first day", () => {
    expect(span("5d", at(2026, 12, 12), at(2026, 12, 31))).toEqual([
      "2026-12-14 07:30",
      "2026-12-19 07:30",
      "2026-12-24 07:30",
      "2026-12-29 07:30",
    ]);
  });

  it("weekly on its own weekday, or on listed days", () => {
    expect(span("weekly", at(2026, 12, 9), at(2026, 12, 24))).toEqual([
      "2026-12-09 07:30",
      "2026-12-16 07:30",
      "2026-12-23 07:30",
    ]);
    expect(span("mon,fri", at(2026, 12, 9), at(2026, 12, 16))).toEqual(["2026-12-11 07:30", "2026-12-14 07:30"]);
    expect(span("every 2w", at(2026, 12, 9), at(2027, 1, 7))).toEqual([
      "2026-12-09 07:30",
      "2026-12-23 07:30",
      "2027-01-06 07:30",
    ]);
  });

  it("monthly keeps the day, or the month's last day when it is shorter", () => {
    const jan31 = at(2027, 1, 31, 9, 0);
    expect(span("monthly", at(2027, 1, 1), at(2027, 5, 1), SH, jan31)).toEqual([
      "2027-01-31 09:00",
      "2027-02-28 09:00",
      "2027-03-31 09:00",
      "2027-04-30 09:00",
    ]);
  });

  it("keeps the local clock time across a DST change", () => {
    const f = at(2027, 3, 12, 7, 30, NY);
    expect(span("daily", at(2027, 3, 13, 0, 0, NY), at(2027, 3, 16, 0, 0, NY), NY, f)).toEqual([
      "2027-03-13 07:30",
      "2027-03-14 07:30",
      "2027-03-15 07:30",
    ]);
  });
});

describe("routines in the text format", () => {
  const YAML = `kedo: 1
project: 宝宝
start: 2026-12-09 07:30
timezone: Asia/Shanghai
tasks:
  - { id: wake, name: 早上起床, dur: 1h30, at: "07:30", repeat: 每天, check: [穿衣服, "[x] 换尿布"] }
  - { id: laundry, name: 洗衣服, dur: 30m, at: "09:00", repeat: every 5d }
  - { id: poop, name: 拉屎、洗屁股, dur: 10m, at: anytime }
`;

  it("reads repeat, check and at: anytime, and writes them back", () => {
    const { doc, issues } = parsePlan(YAML);
    expect(issues).toEqual([]);
    expect(doc?.tasks.map((t) => [t.key, t.repeat, t.anytime, t.mode])).toEqual([
      ["wake", "daily", false, "manual"],
      ["laundry", "every 5d", false, "manual"],
      ["poop", null, true, "manual"],
    ]);
    expect(doc?.tasks[0]?.checklist).toEqual([
      { text: "穿衣服", done: false },
      { text: "换尿布", done: true },
    ]);
    const out = stringifyPlan(doc as NonNullable<typeof doc>);
    expect(out).toContain('repeat: daily, check: [ 穿衣服, "[x] 换尿布" ]');
    expect(out).toContain("at: anytime");
    expect(parsePlan(out).doc).toEqual(doc);
  });

  it("needs a fixed start and a readable rule", () => {
    const { issues } = parsePlan(`kedo: 1
project: x
start: 2026-12-09 07:30
tasks:
  - { id: a, name: A, repeat: daily }
  - { id: b, name: B, at: "08:00", repeat: sometimes }
`);
    expect(issues.map((i) => i.path)).toEqual(["tasks[0].repeat", "tasks[1].repeat"]);
  });
});
