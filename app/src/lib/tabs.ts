// Workspace tabs (desktop app). The window shows a tab strip (TabStrip.tsx); each tab is a frame
// running the whole app for one workspace, so each keeps its own data, project,
// view and undo, as a window would. A frame knows which tab it is from its
// name ("kedo-tab:<key>:<place>", kept across reloads; a place is a connection,
// and for an account one of its workspaces: lib/connections.ts); choosing a
// workspace, closing one, or Start asks the strip, which opens it in a tab, or
// switches to the tab it's open in (never twice).

/** What a tab's frame asks of the strip. */
export type ToStrip =
  /** Open this place: in this tab when it shows Start, else in a tab of its own. */
  | { type: "kedo:open"; key: string; id: string }
  /** This tab shows this place now (an account's workspace, once known), without loading again. */
  | { type: "kedo:here"; key: string; id: string }
  /** The workspace was closed (Close workspace, Other workspaces…). */
  | { type: "kedo:leave"; key: string }
  /** Every change is written (asked before the tab closes). */
  | { type: "kedo:flushed"; key: string }
  /** A tab shortcut pressed in the tab (tabAction). */
  | { type: "kedo:tabkey"; key: string; action: TabAction };

/** What a tab shortcut does: a new tab, close this one, the next / previous, the n-th (1–8; 9: the last). */
export type TabAction = "new" | "close" | "next" | "previous" | { go: number };

const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * The tab shortcuts, as browsers have them: ⌘T / Ctrl+T new tab, ⌘W / Ctrl+W
 * close it, Ctrl+Tab and Ctrl+Shift+Tab (and ⌘⇧] / ⌘⇧[) the next and previous,
 * ⌘1…⌘8 / Ctrl+1…8 a tab, ⌘9 / Ctrl+9 the last. On macOS the menu has ⌘T and
 * ⌘W (lib.rs), so those never reach the page there.
 */
export function tabAction(e: KeyboardEvent): TabAction | null {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (e.altKey) return null;
  if (e.ctrlKey && e.key === "Tab") return e.shiftKey ? "previous" : "next";
  if (!mod) return null;
  if (e.shiftKey && e.code === "BracketRight") return "next";
  if (e.shiftKey && e.code === "BracketLeft") return "previous";
  if (e.shiftKey) return null;
  const k = e.key.toLowerCase();
  if (k === "t") return "new";
  if (k === "w") return "close";
  if (/^[1-9]$/.test(e.key)) return { go: Number(e.key) };
  return null;
}

/** What the strip asks of a tab's frame. */
export type ToTab =
  /** Write every change (before the tab closes). */
  | { type: "kedo:flush" }
  /**
   * Show a menu under the strip's button at `x` (the kedo menu, or the open
   * tab's ▾: FrameMenus.tsx); the same again, or null, closes it.
   */
  | { type: "kedo:menu"; which: "app" | "workspace" | null; x: number };

const NAME = /^kedo-tab:([^:]+):(.*)$/;
const named = typeof window !== "undefined" && window.parent !== window ? NAME.exec(window.name) : null;

/** This frame's tab (null: not in a tab: a plain browser page, or the strip itself). */
export const tabKey: string | null = named?.[1] ?? null;
/** The place this tab shows (a connection, and an account's workspace); null: Start. */
export const tabConnection: string | null = named ? named[2] || null : null;

/** The frame name for a tab showing a place (or Start). */
export const frameName = (key: string, id: string | null) => `kedo-tab:${key}:${id ?? ""}`;

/** Tells the strip this tab shows `id` now, and keeps it for a reload. */
export function showingHere(id: string) {
  if (!tabKey || window.name === frameName(tabKey, id)) return;
  window.name = frameName(tabKey, id);
  toStrip({ type: "kedo:here", id });
}

/** Asks the strip (from a tab's frame). */
export function toStrip(msg: ToStrip extends infer M ? (M extends ToStrip ? Omit<M, "key"> : never) : never) {
  if (!tabKey) return;
  window.parent.postMessage({ ...msg, key: tabKey }, window.location.origin);
}

// In a tab's frame, the tab shortcuts go to the strip (before the app sees them).
if (named)
  window.addEventListener(
    "keydown",
    (e) => {
      const action = tabAction(e);
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      toStrip({ type: "kedo:tabkey", action });
    },
    true,
  );

// In a tab's frame, the desktop app's native side is the window's: the page that
// loaded first got it (Tauri sets it up for the top page).
if (named) {
  const w = window as unknown as Record<string, unknown>;
  const top = window.parent as unknown as Record<string, unknown>;
  // Tauri's are not enumerable: every own name, not Object.keys.
  for (const k of Object.getOwnPropertyNames(top))
    if ((k.startsWith("__TAURI") || k === "__KEDO_DESKTOP__") && w[k] === undefined) w[k] = top[k];
}
