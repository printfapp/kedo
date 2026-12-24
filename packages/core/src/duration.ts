// Durations are integer minutes. Text forms: "20m", "1h", "1h30", "1h30m",
// "2d", "1d2h", "90" (bare number = minutes), with or without spaces between the
// parts ("1h 20m", as formatDuration writes it; "2h 20"; "1h 60m" = 2h). A day is 24h: there are no
// working calendars yet.

const UNIT_MIN = { d: 1440, h: 60, m: 1 } as const;
const PART = /(\d+(?:\.\d+)?)([dhm])/gy;

/** Parses a duration; returns null when the text is not a duration. */
export function parseDuration(text: string): number | null {
  let s = text.trim().toLowerCase().replace(/\s+/g, "");
  if (s === "") return null;
  if (/^\d+$/.test(s)) return Number(s);
  // "1h30", "2h 20": a bare number after hours means minutes.
  if (/h\d+$/.test(s)) s += "m";

  PART.lastIndex = 0;
  let total = 0;
  let consumed = 0;
  let lastUnit = Number.POSITIVE_INFINITY;
  for (let m = PART.exec(s); m; m = PART.exec(s)) {
    const unit = UNIT_MIN[m[2] as keyof typeof UNIT_MIN];
    if (unit >= lastUnit) return null; // units must go d → h → m, once each
    lastUnit = unit;
    total += Number(m[1]) * unit;
    consumed = PART.lastIndex;
  }
  if (consumed !== s.length) return null;
  return Math.round(total);
}

/** Formats minutes compactly: 0 → "0m", 80 → "1h 20m", 1500 → "1d 1h". */
export function formatDuration(minutes: number): string {
  const sign = minutes < 0 ? "-" : "";
  let rest = Math.abs(Math.round(minutes));
  if (rest === 0) return "0m";
  const parts: string[] = [];
  for (const [unit, size] of Object.entries(UNIT_MIN)) {
    const n = Math.floor(rest / size);
    if (n > 0) {
      parts.push(`${n}${unit}`);
      rest -= n * size;
    }
  }
  return sign + parts.join(" ");
}
