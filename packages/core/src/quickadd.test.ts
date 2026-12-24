import { describe, expect, it } from "vitest";
import { durationToken, formatQuickAdd, parseDurationToken, parseQuickAdd, resolveAt } from "./quickadd";
import { formatLocal, zonedEpoch } from "./time";

const strip = (input: string) => {
  const { tokens: _tokens, ...rest } = parseQuickAdd(input);
  return rest;
};

describe("parseQuickAdd", () => {
  it("parses the spec example", () => {
    expect(strip("Mop floor 20m @me #chores >1.1 ^1")).toEqual({
      name: "Mop floor",
      durationMin: 20,
      assignee: "me",
      assignees: ["me"],
      tags: ["chores"],
      deps: [{ ref: "1.1", type: "FS", lagMin: 0 }],
      parent: "1",
      at: null,
      later: false,
      anytime: false,
      optional: false,
      repeat: null,
    });
  });

  it("keeps names in any language", () => {
    const d = parseQuickAdd("拖地 20m @me #家务 >1.1 ^1");
    expect([d.name, d.tags, d.durationMin]).toEqual(["拖地", ["家务"], 20]);
  });

  it("reads Chinese duration units", () => {
    expect(parseQuickAdd("开会 1小时30分钟").durationMin).toBe(90);
    expect(parseQuickAdd("打电话 15分钟").durationMin).toBe(15);
    expect(parseQuickAdd("出差 2天").durationMin).toBe(2880);
  });

  it("reads dependency types and lag", () => {
    expect(parseQuickAdd("x >ss:3.2+10m >ff:1-1h >2").deps).toEqual([
      { ref: "3.2", type: "SS", lagMin: 10 },
      { ref: "1", type: "FF", lagMin: -60 },
      { ref: "2", type: "FS", lagMin: 0 },
    ]);
  });

  it("flags unreadable tokens as errors and leaves them out of the name", () => {
    const d = parseQuickAdd("x >1.1+soon !noon");
    expect(d.name).toBe("x");
    expect(d.tokens.filter((t) => t.kind === "error").map((t) => t.text)).toEqual([">1.1+soon", "!noon"]);
  });

  it("treats quoted text as plain name text", () => {
    expect(strip('"20m run" 30m @me')).toMatchObject({ name: "20m run", durationMin: 30, assignee: "me" });
    expect(parseQuickAdd("「#1 fan」 meetup").name).toBe("#1 fan meetup");
  });

  it("supports quoted values for names with spaces", () => {
    expect(strip('Pair @"Alex Wang" #"deep work"')).toMatchObject({ assignee: "Alex Wang", tags: ["deep work"] });
  });

  it("does not take bare numbers or ordinary words as tokens", () => {
    expect(strip("Read chapter 3 after lunch")).toMatchObject({ name: "Read chapter 3 after lunch", deps: [] });
    expect(strip("Look at photos")).toMatchObject({ name: "Look at photos", at: null });
  });

  it("uses only the first duration", () => {
    expect(strip("Watch 2h movie 30m")).toMatchObject({ name: "Watch movie 30m", durationMin: 120 });
  });

  it("understands English keyword aliases when they fit", () => {
    expect(strip("Mop after 1.1 under 1 at 9:30")).toMatchObject({
      name: "Mop",
      deps: [{ ref: "1.1", type: "FS", lagMin: 0 }],
      parent: "1",
      at: { day: null, time: 570, endTime: null },
    });
  });

  it("reads fixed starts", () => {
    expect(parseQuickAdd("Meet !sat 14:00").at).toEqual({
      day: { kind: "weekday", weekday: 6 },
      time: 840,
      endTime: null,
    });
    expect(parseQuickAdd("Meet !14:00-15:30").at).toEqual({ day: null, time: 840, endTime: 930 });
    expect(parseQuickAdd("Meet !tomorrow").at).toEqual({
      day: { kind: "relative", days: 1 },
      time: null,
      endTime: null,
    });
    expect(parseQuickAdd("见面 !周六 9:00").at?.day).toEqual({ kind: "weekday", weekday: 6 });
    expect(parseQuickAdd("Trip !12-20 8:00").at?.day).toEqual({ kind: "date", year: null, month: 12, day: 20 });
  });

  it("reads !later (no start yet: the Inbox)", () => {
    const d = parseQuickAdd("Call plumber 15m !later");
    expect(d).toMatchObject({ name: "Call plumber", durationMin: 15, later: true, at: null });
    expect(d.tokens.map((t) => t.kind)).toEqual(["name", "name", "duration", "at"]);
    expect(parseQuickAdd("x !9:30").later).toBe(false);
  });

  it("returns token spans for chips", () => {
    const d = parseQuickAdd("Mop 20m !sat 9:30");
    expect(d.tokens.map((t) => [t.kind, t.text])).toEqual([
      ["name", "Mop"],
      ["duration", "20m"],
      ["at", "!sat 9:30"],
    ]);
  });
});

describe("resolveAt", () => {
  const tz = "Asia/Shanghai";
  const now = zonedEpoch(2026, 12, 12, 8, 0, tz); // Sat 08:00
  const at = (text: string) => {
    const a = parseQuickAdd(`x ${text}`).at;
    if (!a) throw new Error("no at");
    const r = resolveAt(a, now, tz);
    return [formatLocal(r.start, tz), r.durationMin];
  };

  it.each([
    ["!sat 14:00", "2026-12-12 14:00", null], // today counts
    ["!sun", "2026-12-13 00:00", null],
    ["!fri 9:00", "2026-12-18 09:00", null],
    ["!14:00", "2026-12-12 14:00", null],
    ["!tomorrow 9:30", "2026-12-13 09:30", null],
    ["!2027-01-02 9:30", "2027-01-02 09:30", null],
    ["!12-20 9:30", "2026-12-20 09:30", null],
    ["!14:00-15:30", "2026-12-12 14:00", 90],
    ["!23:00-1:00", "2026-12-12 23:00", 120],
  ])("%s → %s", (text, start, dur) => {
    expect(at(text)).toEqual([start, dur]);
  });
});

describe("formatQuickAdd", () => {
  it.each([
    "Mop floor 20m @me #chores >1.1 ^1",
    "拖地 1h30 @me #家务",
    "x >ss:3.2+10m >ff:1-1h",
    'Pair @"Alex Wang" #"deep work"',
    "Meet !sat 14:00",
    "Meet !14:00-15:30",
    "Trip 2d !2027-01-02 8:00",
    "Call plumber 15m #errands !later",
  ])("round-trips %s", (text) => {
    const d = parseQuickAdd(text);
    expect(formatQuickAdd(d)).toBe(text);
  });

  it("quotes names that would otherwise parse as tokens", () => {
    const text = formatQuickAdd({ ...parseQuickAdd("x"), name: "Run 5k after work 20m" });
    expect(text).toBe('"Run 5k after work 20m"');
    expect(parseQuickAdd(text).name).toBe("Run 5k after work 20m");
  });

  it("durationToken is re-parseable", () => {
    for (const m of [5, 20, 60, 90, 125, 1440, 2880]) expect(parseDurationToken(durationToken(m))).toBe(m);
  });
});

describe("routines in quick-add", () => {
  it("reads ~repeat and !anytime", () => {
    const d = parseQuickAdd("早上起床 1h30 !7:30 ~每天");
    expect(d).toMatchObject({ name: "早上起床", durationMin: 90, repeat: "daily", anytime: false });
    expect(parseQuickAdd("Laundry 30m ~5d").repeat).toBe("every 5d");
    expect(parseQuickAdd("Poop 10m !anytime")).toMatchObject({ name: "Poop", anytime: true, at: null, later: false });
    const bad = parseQuickAdd("x ~sometimes");
    expect(bad.repeat).toBeNull();
    expect(bad.tokens.find((t) => t.kind === "error")?.message).toMatch(/Can't read repeat/);
  });

  it("writes them back", () => {
    const d = parseQuickAdd("Laundry 30m !9:00 ~5d");
    expect(formatQuickAdd(d)).toBe("Laundry 30m !9:00 ~5d");
    expect(formatQuickAdd(parseQuickAdd("Poop 10m !anytime"))).toBe("Poop 10m !anytime");
    expect(formatQuickAdd(parseQuickAdd('Gym ~"mon,wed"'))).toBe("Gym ~mon,wed");
  });
});

describe("links to tasks whose names have spaces", () => {
  it('reads >"Buy groceries" and >ss:"Cook rice"', () => {
    const d = parseQuickAdd('Cook soup 50m >"Buy groceries" >ss:"Cook rice"');
    expect(d.name).toBe("Cook soup");
    expect(d.deps).toEqual([
      { ref: "Buy groceries", type: "FS", lagMin: 0 },
      { ref: "Cook rice", type: "SS", lagMin: 0 },
    ]);
    expect(formatQuickAdd(d)).toBe('Cook soup 50m >"Buy groceries" >ss:"Cook rice"');
  });
});

describe("!maybe", () => {
  it("marks the task optional, with or without a time", () => {
    const d = parseQuickAdd("Cake 20m !maybe !sat 15:00");
    expect(d).toMatchObject({ name: "Cake", durationMin: 20, optional: true });
    expect(d.at).not.toBeNull();
    expect(formatQuickAdd(d)).toContain("!maybe");
    expect(parseQuickAdd("Cake 20m").optional).toBe(false);
  });
});

describe("several people", () => {
  it("keeps every @person, the first as the lead", () => {
    const d = parseQuickAdd("Bath 30m @me @alex");
    expect([d.assignee, d.assignees]).toEqual(["me", ["me", "alex"]]);
    expect(formatQuickAdd(d)).toBe("Bath 30m @me @alex");
  });
});
