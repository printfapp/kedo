// A tab's half of the strip's menus (TabStrip.tsx): the kedo menu left of the
// tabs and the open tab's ▾ are buttons in the window's strip, but what they do
// needs the tab's workspace, so the tab's frame shows the menu, just under the
// button that asked (the frame starts where the strip ends, at the same left).
import { useCallback, useEffect, useRef, useState } from "react";
import type { ToTab } from "@/lib/tabs";
import { cn } from "@/lib/utils";
import { AppItems, makeAct, menuBox, useDismiss, WorkspaceItems } from "./WorkspaceMenu";

export function FrameMenus({ workspace = true }: { workspace?: boolean }) {
  const [shown, setShown] = useState<{ which: "app" | "workspace"; x: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setShown(null), []);
  useDismiss(!!shown, close, box);
  useEffect(() => {
    const got = (e: MessageEvent) => {
      if (e.source !== window.parent || e.origin !== window.location.origin) return;
      const m = e.data as ToTab;
      if (m?.type !== "kedo:menu") return;
      if (!m.which || (m.which === "workspace" && !workspace)) return setShown(null);
      const which = m.which;
      setShown((now) => (now?.which === which ? null : { which, x: m.x }));
    };
    window.addEventListener("message", got);
    return () => window.removeEventListener("message", got);
  }, [workspace]);
  // The keyboard comes here (Escape, Tab), from the strip's button.
  useEffect(() => {
    if (!shown) return;
    window.focus();
    box.current?.focus();
  }, [shown]);
  if (!shown) return null;
  const act = makeAct(close);
  const left = Math.max(4, Math.min(shown.x, window.innerWidth - 388));
  return (
    <div
      ref={box}
      role="dialog"
      tabIndex={-1}
      aria-label={shown.which === "app" ? "kedo" : "Workspaces"}
      style={{ left }}
      className={cn("fixed top-1 outline-none", menuBox)}
    >
      {shown.which === "app" ? <AppItems act={act} /> : <WorkspaceItems act={act} />}
    </div>
  );
}
