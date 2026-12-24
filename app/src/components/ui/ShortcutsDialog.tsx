// Every keyboard shortcut, by view. Opened with "?" anywhere (outside a text
// field) or the ⌨ button in the header. Keep in step with the views' key handlers.
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { Button } from "./button";

export const useShortcuts = create<{ open: boolean; set: (open: boolean) => void }>((set) => ({
  open: false,
  set: (open) => set({ open }),
}));

/** Each row: the keys (one chip each; any of them works) and what they do. */
const GROUPS: { title: string; keys: [string[], string][] }[] = [
  {
    title: "Anywhere",
    keys: [
      [["?"], "This list"],
      [["["], "Show / hide the sidebar"],
      [["L"], "Track something (the Track box)"],
      [["N"], "New task"],
      [["Delete", "Backspace"], "Delete the selected task(s)"],
      [["Esc"], "Clear the selection / close"],
      [["Enter"], "In a field: save"],
      [["Esc"], "In a field: cancel"],
    ],
  },
  {
    title: "Gantt · task list",
    keys: [
      [["↑", "↓"], "Row above / below"],
      [["←"], "Fold the group, or go to its group"],
      [["→"], "Unfold, or go to the first subtask"],
      [["Alt+↑", "Alt+↓"], "Move the row up / down"],
      [["Tab", "Shift+Tab"], "Indent / outdent (all selected rows)"],
      [["Enter", "F2"], "Rename"],
      [["A"], "Add a task below (Esc right away removes it)"],
      [["Shift+A"], "Add a linked task after it (into the chain A → B)"],
      [["Tab"], "While renaming: go to Duration"],
      [["Ctrl/⌘+D"], "Duplicate below"],
      [["← →"], "On a column splitter: resize"],
    ],
  },
  {
    title: "Gantt · timeline",
    keys: [
      [["D", "W", "M"], "Fit a day, week, month"],
      [["T"], "Today"],
      [["+", "−"], "Zoom in / out"],
    ],
  },
  {
    title: "Mouse",
    keys: [
      [["Double-click"], "Open the details (on a name: rename)"],
      [["Ctrl/⌘-click", "Shift-click"], "Select several rows"],
      [["Right-click"], "Copy start / end, rename, duplicate, indent, delete"],
      [["Wheel"], "Scroll the rows"],
      [["Shift+wheel"], "Move through time"],
      [["Drag", "Middle-drag", "Right-drag"], "Pan the timeline (drag on empty space)"],
      [["Right button + wheel", "Ctrl/⌘+wheel", "pinch"], "Zoom around the pointer"],
    ],
  },
  {
    title: "Calendar",
    keys: [
      [["←", "→"], "Previous / next day, week or month"],
      [["T"], "Today"],
      [["D", "W", "M"], "Day, week, month"],
    ],
  },
  {
    title: "Reports",
    keys: [
      [["←", "→"], "Previous / next period"],
      [["T"], "This period"],
    ],
  },
];

export function ShortcutsDialog() {
  const { open, set } = useShortcuts();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key !== "?" || e.metaKey || e.ctrlKey || el.closest("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      set(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [set]);
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label="Keyboard shortcuts"
      onClose={() => set(false)}
      onKeyDown={(e) => e.stopPropagation()}
      // A click outside the box (on the backdrop) closes it.
      onClick={(e) => e.target === e.currentTarget && set(false)}
      className="m-auto max-h-[88vh] w-[880px] max-w-[95vw] overflow-auto rounded-xl bg-panel p-0 text-[13px] text-ink shadow-[0_12px_40px_rgba(20,24,31,.18)] backdrop:bg-black/20"
    >
      {open && (
        <div className="flex flex-col gap-3 p-4">
          <div className="text-[15px] font-semibold">Keyboard shortcuts</div>
          {/* Two balanced columns; in each row the keys line up on the left. */}
          <div className="columns-2 gap-8">
            {GROUPS.map((g) => (
              <section key={g.title} aria-label={g.title} className="mb-4 break-inside-avoid">
                <div className="pb-1.5 text-[11px] font-semibold tracking-wider text-muted uppercase">{g.title}</div>
                {g.keys.map(([keys, what]) => (
                  <div key={keys.join() + what} className="grid grid-cols-[150px_1fr] items-baseline gap-3 py-[3px]">
                    <span className="flex flex-wrap gap-1">
                      {keys.map((k) => (
                        <kbd
                          key={k}
                          className="rounded border border-line bg-chip px-1.5 font-mono text-[11px] whitespace-nowrap"
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                    <span>{what}</span>
                  </div>
                ))}
              </section>
            ))}
          </div>
          <Button variant="ghost" className="self-end" onClick={() => set(false)}>
            Close
          </Button>
        </div>
      )}
    </dialog>
  );
}
