// Right-click menu on a task: copy its full start / end ("2026-12-12 09:00"),
// open its details. Opened with openTaskMenu (rows, bars, Calendar events).
import { formatLocal } from "@kedo/core";
import { useEffect, useRef } from "react";
import { selection, type TaskAction, taskAction, toast, useUi } from "@/lib/store";

/** What plain Delete (the key, this item) does once a choice is remembered (Settings › Editing). */
const DELETE_SAYS: Record<string, string> = {
  reconnect: " — reconnects the tasks after it",
  keep: " — keeps their times",
  plain: " — just deletes",
};

export function TaskMenu() {
  const at = useUi((u) => u.taskMenu);
  const remembered = useUi((u) => u.deleteLinked);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = () => useUi.getState().set({ taskMenu: null });
    if (!at) return;
    const outside = (e: MouseEvent) => !box.current?.contains(e.target as Node) && close();
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
    };
    window.addEventListener("mousedown", outside);
    window.addEventListener("keydown", esc, true);
    window.addEventListener("blur", close);
    box.current?.querySelector("button")?.focus();
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("keydown", esc, true);
      window.removeEventListener("blur", close);
    };
  }, [at]);
  if (!at) return null;
  const close = () => useUi.getState().set({ taskMenu: null });
  const n = at.where === "gantt" ? Math.max(1, selection(useUi.getState()).length) : 1;
  const act = (a: TaskAction) => {
    close();
    taskAction(a, at.id);
  };

  const copy = async (what: string, t: number | null) => {
    close();
    if (t == null) return;
    const text = formatLocal(t, at.tz);
    try {
      await navigator.clipboard.writeText(text);
      toast(`Copied ${what}: ${text}`);
    } catch {
      toast(`Couldn't copy. ${what[0]?.toUpperCase()}${what.slice(1)}: ${text}`);
    }
  };
  const item =
    "flex w-full items-center justify-between gap-4 rounded px-2 py-1.5 text-left hover:bg-ground focus:bg-ground focus:outline-none disabled:opacity-40";
  return (
    <div
      ref={box}
      role="menu"
      aria-label={`${at.name} menu`}
      style={{ left: Math.min(at.x, window.innerWidth - 260), top: Math.min(at.y, window.innerHeight - 140) }}
      className="fixed z-50 flex w-[250px] flex-col rounded-md border border-line bg-panel p-1 text-[13px] text-ink shadow-lg"
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const items = [...(box.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      }}
    >
      <button
        type="button"
        role="menuitem"
        className={item}
        disabled={at.start == null}
        onClick={() => void copy("start", at.start)}
      >
        Copy start{" "}
        <span className="text-xs text-muted tabular-nums">{at.start != null ? formatLocal(at.start, at.tz) : "—"}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className={item}
        disabled={at.end == null}
        onClick={() => void copy("end", at.end)}
      >
        Copy end{" "}
        <span className="text-xs text-muted tabular-nums">{at.end != null ? formatLocal(at.end, at.tz) : "—"}</span>
      </button>
      <div className="my-1 border-t border-line-soft" />
      {at.where === "gantt" && (
        <>
          <Item label="Rename" keys="F2" disabled={n > 1} onClick={() => act("rename")} />
          <Item label={n > 1 ? `Duplicate ${n} tasks` : "Duplicate"} keys="⌘D" onClick={() => act("duplicate")} />
          <Item label={n > 1 ? `Indent ${n} tasks` : "Indent"} keys="Tab" onClick={() => act("indent")} />
          <Item label={n > 1 ? `Outdent ${n} tasks` : "Outdent"} keys="⇧Tab" onClick={() => act("outdent")} />
          {n > 1 && (
            <>
              <Item label={`Link ${n} tasks in order`} keys="" onClick={() => act("chain")} />
              <Item label="Unlink them" keys="" onClick={() => act("unchain")} />
            </>
          )}
        </>
      )}
      <Item
        label={`${n > 1 ? `Delete ${n} tasks` : "Delete"}${at.linked ? (DELETE_SAYS[remembered] ?? "") : ""}`}
        keys="Del"
        danger
        onClick={() => act("delete")}
      />
      {at.linked && (
        <>
          <Item label="Delete and reconnect" keys="" danger onClick={() => act("deleteReconnect")} />
          <Item label="Delete, keep times" keys="" danger onClick={() => act("deleteKeep")} />
          <Item label="Delete only" keys="" danger onClick={() => act("deletePlain")} />
        </>
      )}
      <div className="my-1 border-t border-line-soft" />
      <Item
        label={at.where === "gantt" ? "Show in Calendar" : "Show in Gantt"}
        keys=""
        disabled={at.where === "gantt" && at.start == null}
        onClick={() => act("show")}
      />
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={() => {
          close();
          useUi.getState().open(at.id);
        }}
      >
        Open details
      </button>
    </div>
  );
}

function Item(p: { label: string; keys: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={p.disabled}
      onClick={p.onClick}
      className={`flex w-full items-center justify-between gap-4 rounded px-2 py-1.5 text-left hover:bg-ground focus:bg-ground focus:outline-none disabled:opacity-40 ${p.danger ? "text-now" : ""}`}
    >
      {p.label} <kbd className="text-[11px] text-muted">{p.keys}</kbd>
    </button>
  );
}
