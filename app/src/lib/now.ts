// A ticking clock for "now" lines, banners and running timers.
import { useEffect, useState } from "react";

const nowMin = () => Math.floor(Date.now() / 60000);

/** The current epoch minute, refreshed every `stepMs`. */
export function useNow(stepMs = 30_000): number {
  const [now, setNow] = useState(nowMin);
  useEffect(() => {
    const t = setInterval(() => setNow(nowMin()), stepMs);
    return () => clearInterval(t);
  }, [stepMs]);
  return now;
}

/** The current time in seconds, ticking every second while `on`. */
export function useSeconds(on: boolean): number {
  const [s, setS] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setS(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, [on]);
  return s;
}

/** "0:45:12" */
export function fmtElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}
