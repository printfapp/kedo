// The desktop app's window: a tab per open workspace (a .kedo file, or one an
// add-on keeps: lib/addons.ts tabs) and, under it, the open tab. Each tab is a frame running the app for its workspace
// (lib/tabs.ts). A workspace that's open already is switched to, never opened
// twice; + opens Start in a new tab; closing the last tab shows Start. A file
// the system asks kedo to open (double-click; a second launch on Windows and
// Linux, handed over by the single-instance plugin) opens in a tab. The tabs
// are remembered for the next launch. Tabs: ⌘T / Ctrl+T, ⌘W / Ctrl+W, Ctrl+Tab,
// ⌘1…9 (lib/tabs.ts tabAction; on macOS ⌘T and ⌘W are menu items, lib.rs);
// dragged to reorder. The window's title is the open tab's. Left of the tabs,
// the kedo menu (New workspace…, Open…, the places to switch to); the open
// tab's ▾, its workspace's menu (Save a copy…, Show in Finder, Close…). The
// frame shows them (FrameMenus.tsx), as they need its workspace.
import { ChevronDown, FileText, Plus, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChannelBadge } from "@/components/ui/ChannelBadge";
import { addons } from "@/lib/addons";
import {
  type Connection,
  connectionById,
  fileName,
  isFile,
  rememberFile,
  splitPlace,
  workspaceNameAt,
} from "@/lib/connections";
import { files, windowSide } from "@/lib/desktop";
import { frameName, type TabAction, type ToStrip, type ToTab, tabAction } from "@/lib/tabs";

interface Tab {
  key: string;
  /** The place it shows (a connection, and an account's workspace: lib/connections.ts); null: Start. */
  id: string | null;
  /** The place its frame was opened with, when the frame has since said which workspace that is (kedo:here). */
  frame?: string | null;
}
interface Tabs {
  tabs: Tab[];
  active: string;
}

const KEY = "kedo.tabs";
/** Before tabs: the one workspace in use. */
const CURRENT = "kedo.connection";

const newKey = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const start = (): Tab => ({ key: newKey(), id: null });

function load(): Tabs {
  try {
    const t = JSON.parse(localStorage.getItem(KEY) ?? "null") as Tabs | null;
    const tabs = (t?.tabs ?? []).filter((x) => x.id === null || connectionById(x.id));
    if (tabs.length)
      return { tabs, active: tabs.some((x) => x.key === t?.active) ? (t?.active ?? "") : (tabs[0]?.key ?? "") };
  } catch {}
  const id = localStorage.getItem(CURRENT);
  const first: Tab = { key: newKey(), id: id && connectionById(id) ? id : null };
  return { tabs: [first], active: first.key };
}

/** "Family" (a file, or an account's workspace), the account (its workspace not known yet), "Start". */
export function tabLabel(id: string | null): string {
  const c = id ? connectionById(id) : undefined;
  if (!c || !id) return "Start";
  if (isFile(c)) return fileName(c.path ?? "");
  return workspaceNameAt(id) ?? accountLabel(c);
}

/** A workspace that isn't a file, as its add-on names it. */
const accountLabel = (c: Connection) => addons.tabs?.label(c) ?? c.url;

/** A tab showing this place: the same one, or for an account with no workspace said, any of its workspaces. */
const showing = (t: Tab, id: string) =>
  t.id === id || (!!t.id && !splitPlace(id).workspace && splitPlace(t.id).conn === id);

export function TabStrip() {
  const [state, setState] = useState<Tabs>(load);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  // Tabs opened once stay loaded (switching back keeps the project, the view, the undo).
  const [loaded, setLoaded] = useState(() => new Set([state.active]));
  // Signing in, a renamed or moved file: the labels follow the saved connections.
  const [, setTick] = useState(0);
  useEffect(() => {
    const changed = () => setTick((n) => n + 1);
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  const save = useCallback((next: Tabs) => {
    localStorage.setItem(KEY, JSON.stringify(next));
    const id = next.tabs.find((t) => t.key === next.active)?.id;
    if (id) localStorage.setItem(CURRENT, id);
    setLoaded((l) => (l.has(next.active) ? l : new Set([...l, next.active])));
    setState(next);
  }, []);
  const stateRef = useRef(state);
  stateRef.current = state;

  /** Opens a connection: the tab it's in, else `from` when that shows Start, else a new tab. */
  const open = useCallback(
    (id: string, from?: string) => {
      const s = stateRef.current;
      const there = s.tabs.find((t) => showing(t, id));
      const fromStart = from && s.tabs.find((t) => t.key === from && t.id === null);
      // The tab asking shows it already (its file was found again: Locate…): it loads it again.
      if (there && there.key === from) return frames.current.get(from)?.contentWindow?.location.reload();
      if (there) {
        const tabs = fromStart && from !== there.key ? s.tabs.filter((t) => t.key !== from) : s.tabs;
        return save({ tabs, active: there.key });
      }
      if (fromStart) return save({ tabs: s.tabs.map((t) => (t.key === from ? { key: t.key, id } : t)), active: from });
      const tab = { key: newKey(), id };
      const i = s.tabs.findIndex((t) => t.key === (from ?? s.active));
      const tabs = [...s.tabs];
      tabs.splice(i < 0 ? tabs.length : i + 1, 0, tab);
      save({ tabs, active: tab.key });
    },
    [save],
  );

  /** Takes a tab away (once its file has every change); the last one becomes Start. */
  const close = useCallback(
    async (key: string) => {
      const frame = frames.current.get(key);
      const tab = stateRef.current.tabs.find((t) => t.key === key);
      if (frame?.contentWindow && tab?.id)
        await new Promise<void>((done) => {
          const timer = setTimeout(finish, 5000);
          function finish() {
            clearTimeout(timer);
            window.removeEventListener("message", got);
            done();
          }
          function got(e: MessageEvent) {
            const m = e.data as ToStrip;
            if (e.source === frame?.contentWindow && m?.type === "kedo:flushed") finish();
          }
          window.addEventListener("message", got);
          frame.contentWindow?.postMessage({ type: "kedo:flush" } satisfies ToTab, window.location.origin);
        });
      const s = stateRef.current;
      const i = s.tabs.findIndex((t) => t.key === key);
      const rest = s.tabs.filter((t) => t.key !== key);
      if (!rest.length) {
        const t = start();
        return save({ tabs: [t], active: t.key });
      }
      const active = s.active === key ? (rest[Math.min(i, rest.length - 1)]?.key ?? "") : s.active;
      save({ tabs: rest, active });
    },
    [save],
  );

  /** A tab shortcut or menu item. */
  const act = useCallback(
    (action: TabAction) => {
      const s = stateRef.current;
      const i = s.tabs.findIndex((t) => t.key === s.active);
      const pick = (j: number) => {
        const t = s.tabs[(j + s.tabs.length) % s.tabs.length];
        if (t) save({ ...s, active: t.key });
      };
      if (action === "new") {
        const t = start();
        const tabs = [...s.tabs];
        tabs.splice(i + 1, 0, t);
        save({ tabs, active: t.key });
      } else if (action === "close") void close(s.active);
      else if (action === "next") pick(i + 1);
      else if (action === "previous") pick(i - 1);
      else if (action.go === 9) pick(s.tabs.length - 1);
      else if (action.go <= s.tabs.length) pick(action.go - 1);
    },
    [save, close],
  );

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const a = tabAction(e);
      if (!a) return;
      e.preventDefault();
      act(a);
    };
    window.addEventListener("keydown", key);
    let stop: (() => void) | undefined;
    void windowSide
      .onMenu(act)
      .then((u) => {
        stop = u;
      })
      .catch(() => {});
    return () => {
      window.removeEventListener("keydown", key);
      stop?.();
    };
  }, [act]);

  // What the tabs ask.
  useEffect(() => {
    const got = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const m = e.data as ToStrip;
      if (m?.type === "kedo:tabkey") act(m.action);
      else if (m?.type === "kedo:open") open(m.id, m.key);
      else if (m?.type === "kedo:here") {
        // An account's tab knows its workspace now; if another tab shows it already, that one stays.
        const s = stateRef.current;
        const other = s.tabs.find((t) => t.key !== m.key && t.id === m.id);
        if (other) {
          const tabs = s.tabs.filter((t) => t.key !== m.key);
          save({ tabs, active: s.active === m.key ? other.key : s.active });
        } else
          save({
            ...s,
            tabs: s.tabs.map((t) =>
              t.key === m.key ? { ...t, id: m.id, frame: t.frame === undefined ? t.id : t.frame } : t,
            ),
          });
      } else if (m?.type === "kedo:leave") {
        const s = stateRef.current;
        if (s.tabs.length > 1) void close(m.key);
        else save({ ...s, tabs: s.tabs.map((t) => (t.key === m.key ? { key: t.key, id: null } : t)) });
      }
    };
    window.addEventListener("message", got);
    return () => window.removeEventListener("message", got);
  }, [open, close, save, act]);

  // Files the system asks kedo to open: at launch, and while it runs.
  useEffect(() => {
    let stop: (() => void) | undefined;
    void files
      .opened()
      .then((paths) => {
        for (const p of paths) open(rememberFile(p), stateRef.current.active);
      })
      .catch(() => {});
    void files
      .onOpen((p) => open(rememberFile(p), stateRef.current.active))
      .then((u) => {
        stop = u;
      });
    return () => stop?.();
  }, [open]);

  // The kedo command follows the file in the open tab.
  const activeId = state.tabs.find((t) => t.key === state.active)?.id ?? null;
  const activeLabel = tabLabel(activeId);
  useEffect(() => {
    const c = activeId ? connectionById(activeId) : undefined;
    void files.setOpen(c && isFile(c) ? (c.path ?? null) : null).catch(() => {});
    document.title = activeLabel;
    void windowSide.setTitle(activeLabel).catch(() => {});
  }, [activeId, activeLabel]);
  // The keyboard goes to the open tab.
  useEffect(() => {
    frames.current.get(state.active)?.contentWindow?.focus();
  }, [state.active]);

  /** Shows a menu in the open tab's frame, under the button (null: closes it). */
  const menu = (which: "app" | "workspace" | null, from?: HTMLElement | null) => {
    const x = from?.getBoundingClientRect().left ?? 0;
    for (const [key, f] of frames.current)
      f.contentWindow?.postMessage(
        { type: "kedo:menu", which: key === stateRef.current.active ? which : null, x } satisfies ToTab,
        window.location.origin,
      );
  };

  // Dragging a tab along the strip reorders the tabs (a click without moving opens it).
  const drag = useRef<{ key: string; x: number; moved: boolean } | null>(null);
  const tabEls = useRef(new Map<string, HTMLElement>());
  const [dragging, setDragging] = useState<string | null>(null);
  const onDown = (e: React.PointerEvent, key: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-close],[data-menu]")) return;
    drag.current = { key, x: e.clientX, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientX - d.x) < 5) return;
    d.moved = true;
    setDragging(d.key);
    const s = stateRef.current;
    const from = s.tabs.findIndex((t) => t.key === d.key);
    // The place it's over: after every other tab whose middle is left of the pointer.
    let to = 0;
    for (const t of s.tabs) {
      if (t.key === d.key) continue;
      const r = tabEls.current.get(t.key)?.getBoundingClientRect();
      if (r && e.clientX > r.left + r.width / 2) to++;
    }
    if (to === from) return;
    const tabs = s.tabs.filter((t) => t.key !== d.key);
    tabs.splice(to, 0, s.tabs[from] as Tab);
    setState({ ...s, tabs });
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setDragging(null);
    if (d?.moved) save(stateRef.current);
    else if (d) save({ ...stateRef.current, active: d.key });
  };

  return (
    <div className="flex h-screen flex-col bg-ground text-[13px] text-ink">
      <div
        className="flex h-9 shrink-0 items-end gap-0.5 bg-line px-2"
        onPointerDown={(e) => !(e.target as HTMLElement).closest("[data-menu]") && menu(null)}
      >
        <div className="mr-1 mb-0.5 flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-menu
            aria-label="kedo menu"
            title="New workspace, Open…, and the workspaces to switch to"
            onClick={(e) => menu("app", e.currentTarget)}
            className="flex h-7 items-center gap-0.5 rounded-md px-1.5 hover:bg-panel/50"
          >
            <img src="/favicon.svg" alt="" className="size-5" />
            <ChevronDown size={12} aria-hidden className="text-muted" />
          </button>
          <ChannelBadge />
        </div>
        <div role="tablist" aria-label="Open workspaces" className="flex min-w-0 items-end gap-0.5">
          {state.tabs.map((t) => {
            const c = t.id ? connectionById(t.id) : undefined;
            const on = t.key === state.active;
            const label = tabLabel(t.id);
            return (
              <div
                key={t.key}
                ref={(el) => {
                  if (el) tabEls.current.set(t.key, el);
                  else tabEls.current.delete(t.key);
                }}
                onPointerDown={(e) => onDown(e, t.key)}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                data-dragging={dragging === t.key || undefined}
                className={`flex h-[30px] min-w-[110px] max-w-[220px] flex-1 touch-none items-center gap-1 rounded-t-lg pr-1 pl-3 select-none ${
                  on ? "bg-panel text-ink" : "text-muted hover:bg-panel/50"
                } ${dragging === t.key ? "shadow-[0_0_0_1px_var(--color-line)]" : ""}`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={on}
                  title={c ? (isFile(c) ? c.path : (addons.tabs?.title(c) ?? c.url)) : undefined}
                  onClick={() => save({ ...state, active: t.key })}
                  onAuxClick={(e) => e.button === 1 && void close(t.key)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                >
                  {c && isFile(c) && <FileText size={14} aria-hidden className="shrink-0 text-accent" />}
                  {c && !isFile(c) && addons.tabs?.icon}
                  <span className={`truncate ${on ? "font-semibold" : "font-medium"}`}>{label}</span>
                </button>
                {on && t.id && (
                  <button
                    type="button"
                    data-menu
                    aria-label={`Workspace: ${label}`}
                    title={c ? (isFile(c) ? c.path : (addons.tabs?.title(c) ?? c.url)) : undefined}
                    onClick={() => menu("workspace", tabEls.current.get(t.key))}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-muted hover:bg-line hover:text-ink"
                  >
                    <ChevronDown size={12} aria-hidden />
                  </button>
                )}
                <button
                  type="button"
                  data-close
                  aria-label={`Close ${label}`}
                  onClick={() => void close(t.key)}
                  className="flex size-5 shrink-0 items-center justify-center rounded text-muted hover:bg-line hover:text-ink"
                >
                  <X size={12} aria-hidden />
                </button>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          aria-label="New tab"
          title="New tab: open or make another workspace"
          onClick={() => {
            const t = start();
            save({ tabs: [...state.tabs, t], active: t.key });
          }}
          className="mb-0.5 flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-line"
        >
          <Plus size={16} aria-hidden />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        {state.tabs
          .filter((t) => loaded.has(t.key))
          .map((t) => (
            <iframe
              // A new frame when the tab's workspace changes (Start → a file); not when it says which it is.
              key={`${t.key}:${(t.frame === undefined ? t.id : t.frame) ?? ""}`}
              ref={(el) => {
                if (el) frames.current.set(t.key, el);
                else frames.current.delete(t.key);
              }}
              name={frameName(t.key, t.id)}
              title={tabLabel(t.id)}
              src="/"
              data-active={t.key === state.active || undefined}
              className={`absolute inset-0 size-full border-0 ${t.key === state.active ? "" : "invisible"}`}
            />
          ))}
      </div>
    </div>
  );
}
