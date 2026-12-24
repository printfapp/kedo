import { describe, expect, it } from "vitest";
import { formatDuration, parseDuration } from "./duration";

describe("parseDuration", () => {
  it.each([
    ["20m", 20],
    ["1h", 60],
    ["1h30", 90],
    ["1h30m", 90],
    ["1h 30m", 90], // as formatDuration writes it (decided 2026-12-13)
    ["2d", 2880],
    ["1d2h", 1560],
    ["90", 90],
    ["1.5h", 90],
    [" 45M ", 45],
  ])("%s → %s", (input, expected) => {
    expect(parseDuration(input)).toBe(expected);
  });

  it.each(["", "abc", "m", "30m1h", "1h1h", "10x", "h30"])("rejects %j", (input) => {
    expect(parseDuration(input)).toBeNull();
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0m"],
    [20, "20m"],
    [60, "1h"],
    [80, "1h 20m"],
    [1500, "1d 1h"],
    [-15, "-15m"],
  ])("%s → %s", (input, expected) => {
    expect(formatDuration(input)).toBe(expected);
  });
});

describe("durations with spaces", () => {
  it("reads what formatDuration writes, and loose forms", () => {
    expect(parseDuration("1h 20m")).toBe(80);
    expect(parseDuration(formatDuration(1500))).toBe(1500);
    expect(parseDuration("2h 20")).toBe(140);
    expect(parseDuration("1h 60m")).toBe(120);
    expect(parseDuration("1d 2h 30")).toBe(1590);
    expect(parseDuration("1h30")).toBe(90);
    expect(parseDuration("2h 20 m")).toBe(140);
    expect(parseDuration("20 m h")).toBeNull();
  });
});
