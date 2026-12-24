import { describe, expect, it } from "vitest";
import { checkEntry, expectedNext, formatAmounts, parseTrack, sumEntries, trackTimes } from "./entries";
import { zonedEpoch } from "./time";
import type { Entry, Tracker } from "./types";

const poop: Tracker = {
  id: "p",
  name: "Poop",
  icon: "💩",
  kind: "moment",
  unit: "",
  personId: null,
  sort: 1,
  fields: [
    { key: "consistency", label: "Consistency", type: "choice", options: ["watery", "soft", "normal", "hard"] },
    { key: "colour", label: "Colour", type: "choice", options: ["yellow", "green", "brown", "other"] },
  ],
};
const feed: Tracker = {
  id: "f",
  name: "Feed",
  icon: "🍼",
  kind: "either",
  unit: "ml",
  personId: null,
  sort: 2,
  fields: [
    {
      key: "kind",
      label: "Kind",
      type: "choice",
      options: ["breast L", "breast R", "bottle (formula)", "bottle (breast milk)", "solids"],
    },
  ],
};
const all = [poop, feed];
const entry = (e: Partial<Entry>): Entry => ({
  id: "e",
  taskId: null,
  trackerId: null,
  personId: null,
  at: 0,
  end: null,
  running: false,
  amount: null,
  unit: "",
  values: {},
  note: "",
  ...e,
});

describe("parseTrack", () => {
  it("reads the examples of the track line", () => {
    expect(parseTrack("poop soft", all)).toMatchObject({ tracker: poop, values: { consistency: "soft" }, when: "" });
    expect(parseTrack("feed bottle formula 120ml 14:20", all)).toMatchObject({
      tracker: feed,
      values: { kind: "bottle (formula)" },
      amount: 120,
      when: "14:20",
    });
    expect(parseTrack("feed breast L 14:00-14:25", all)).toMatchObject({
      values: { kind: "breast L" },
      when: "14:00-14:25",
    });
  });
  it("takes a start of the name, a spaced unit, a length, a note, and settles words", () => {
    expect(parseTrack("fe formula 90 ml 15m sleepy", all)).toMatchObject({
      tracker: feed,
      values: { kind: "bottle (formula)" },
      amount: 90,
      lengthMin: 15,
      note: "sleepy",
    });
    expect(parseTrack("poop green hard yesterday 9:10", all)).toMatchObject({
      values: { consistency: "hard", colour: "green" },
      when: "yesterday 9:10",
    });
  });
  it('takes a bare number as the amount when the tracker has a unit (the Track box: "feed 120 14:30")', () => {
    expect(parseTrack("feed 120 14:30", all)).toMatchObject({ tracker: feed, amount: 120, when: "14:30", note: "" });
    expect(parseTrack("feed 120 ml formula", all)).toMatchObject({ amount: 120, values: { kind: "bottle (formula)" } });
    // No unit: a number is part of the note.
    expect(parseTrack("poop 2", all)).toMatchObject({ amount: null, note: "2" });
  });

  it("says what's unclear", () => {
    expect(parseTrack("feed bottle 120ml", all)).toEqual({
      error: "“bottle”: bottle (formula) or bottle (breast milk)?",
    });
    expect(parseTrack("nap", all)).toMatchObject({ error: expect.stringContaining("No tracker “nap”") });
    expect(parseTrack("", all)).toEqual({ error: "Name a tracker." });
  });
});

describe("sums and checks", () => {
  it("counts, adds time (a running timer up to now) and amounts per unit", () => {
    const s = sumEntries(
      [
        entry({ at: 0, end: 30 }),
        entry({ at: 100, taskId: "t", running: true }), // running timer
        entry({ at: 50, trackerId: "f", amount: 120, unit: "ml" }),
        entry({ at: 60, trackerId: "f", amount: 60, unit: "ml" }),
        entry({ at: 70, trackerId: "p" }), // a moment: no time
        entry({ at: 80, taskId: "t", amount: 2, unit: "L" }), // an amount recorded on Done: not a timer
      ],
      110,
    );
    expect(s).toEqual({ count: 6, minutes: 40, amounts: { ml: 180, L: 2 } });
    expect(formatAmounts({ ml: 180, g: 2.5 })).toBe("180 ml · 2.5 g");
  });
  it("checks values against the tracker", () => {
    expect(checkEntry(poop, { end: null, values: { consistency: "soft" } })).toEqual([]);
    expect(checkEntry(poop, { end: 10, values: { consistency: "runny", size: "big" } })).toEqual([
      "Poop is a moment, not a span.",
      "Consistency: one of watery, soft, normal, hard.",
      "Poop has no field “size”.",
    ]);
  });
});

describe("trackTimes", () => {
  const tz = "Europe/London";
  const now = zonedEpoch(2026, 12, 14, 10, 0, tz);
  it("now, a passed time, a later time (yesterday's), a range, a length", () => {
    expect(trackTimes({ when: "", lengthMin: null }, now, tz)).toEqual({ at: now, end: null });
    expect(trackTimes({ when: "9:15", lengthMin: null }, now, tz)).toEqual({ at: now - 45, end: null });
    expect(trackTimes({ when: "14:30", lengthMin: null }, now, tz)).toEqual({ at: now + 270 - 1440, end: null });
    expect(trackTimes({ when: "8:00-8:40", lengthMin: null }, now, tz)).toEqual({ at: now - 120, end: now - 80 });
    expect(trackTimes({ when: "", lengthMin: 25 }, now, tz)).toEqual({ at: now - 25, end: now });
    expect(trackTimes({ when: "zz:99", lengthMin: null }, now, tz)).toMatchObject({ error: expect.any(String) });
  });
});

describe("expectedNext", () => {
  const at = (...ms: number[]) => ms.map((m) => ({ at: m }));
  it("adds the median gap to the last one", () => {
    // Gaps 180, 160, 200: median 180.
    expect(expectedNext(at(1000, 1180, 1340, 1540), 1600)).toBe(1720);
  });
  it("ignores a night's gap, the future and old entries", () => {
    // 600 is a night (over 8 h); 9000 is after now; -5000 is older than 3 days.
    expect(expectedNext(at(-5000, 1000, 1180, 1780, 1960, 9000), 2000)).toBe(2140);
  });
  it("needs three entries", () => {
    expect(expectedNext(at(1000, 1180), 1200)).toBeNull();
  });
});
