// Light, dark, or as the system is (the default). The colours are CSS variables
// (index.css): dark ones under [data-theme="dark"], and under the system's dark
// setting unless [data-theme="light"]. So "system" needs no script to look right
// from the first paint; a choice sets data-theme on <html>. Kept on this device;
// every tab and window of the app follows a change at once.
import { useSyncExternalStore } from "react";
import { desktop } from "./desktop";

export type ThemeChoice = "system" | "light" | "dark";

const KEY = "kedo.theme";
const dark = () => matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

export function themeChoice(): ThemeChoice {
  const v = localStorage.getItem(KEY);
  return v === "light" || v === "dark" ? v : "system";
}

/** What shows now: the choice, or the system's. */
export const isDark = () => {
  const c = themeChoice();
  return c === "dark" || (c === "system" && dark().matches);
};

function apply() {
  const c = themeChoice();
  const el = document.documentElement;
  if (c === "system") delete el.dataset.theme;
  else el.dataset.theme = c;
  const on = isDark();
  el.style.colorScheme = on ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", on ? "#0f1115" : "#f6f7f9");
  // The desktop window's title bar too (null: as the system is).
  if (desktop && window.parent === window)
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().setTheme(c === "system" ? null : c))
      .catch(() => {});
  for (const f of listeners) f();
}

export function setTheme(c: ThemeChoice) {
  if (c === "system") localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, c);
  apply();
}

/** Once, as the page starts: the choice applied, and kept up with (the system's setting, other tabs). */
export function startTheme() {
  apply();
  dark().addEventListener("change", apply);
  window.addEventListener("storage", (e) => {
    if (e.key === KEY || e.key === null) apply();
  });
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

/** The choice, for a settings control. */
export const useThemeChoice = () => useSyncExternalStore(subscribe, themeChoice);
/** Whether it's dark now, for what's drawn in code (canvas, charts). */
export const useDark = () => useSyncExternalStore(subscribe, isDark);
