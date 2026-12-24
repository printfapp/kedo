// Shows or hides the details panel (also opened by clicking a task).
import { type LucideIcon, PanelLeft, PanelRight, PanelRightClose } from "lucide-react";
import { useUi } from "@/lib/store";
import { Button } from "./button";

/** At the start of each view's toolbar while the sidebar is hidden: shows it again. */
export function SidebarToggle() {
  const open = useUi((u) => u.sidebarOpen);
  if (open) return null;
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="Show sidebar"
      title="Show projects, people and tags ([)"
      onClick={() => useUi.getState().set({ sidebarOpen: true })}
    >
      <PanelLeft size={16} aria-hidden />
    </Button>
  );
}

export function DetailsToggle() {
  const open = useUi((u) => u.inspectorOpen);
  const label = open ? "Hide details" : "Show details";
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      aria-pressed={open}
      title={`${label} (click a task to open it)`}
      onClick={() => useUi.getState().set({ inspectorOpen: !open })}
    >
      {open ? <PanelRightClose size={16} aria-hidden /> : <PanelRight size={16} aria-hidden />}
    </Button>
  );
}

/** A footer hint: the key, an icon for what it does, and the words (shown on hover). */
export type KeyHint = [key: string, icon: LucideIcon, what: string];

/** Footer list of keys: each key as a chip, then an icon; hovering one says what it does. */
export function KeyHints({ keys }: { keys: KeyHint[] }) {
  return (
    // One line: those that don't fit whole drop off the end (wrapped onto a hidden second line).
    <span className="ml-auto flex h-[18px] min-w-0 flex-wrap items-center justify-end gap-x-3 overflow-hidden">
      {keys.map(([k, Icon, what]) => (
        <span
          key={k}
          title={`${k}: ${what}`}
          className="flex h-[18px] cursor-help items-center gap-1 whitespace-nowrap hover:text-ink"
        >
          <kbd className="rounded border border-line bg-chip px-1 font-mono text-[10px] leading-4 text-ink">{k}</kbd>
          <Icon size={13} aria-hidden />
          <span className="sr-only">{what}</span>
        </span>
      ))}
    </span>
  );
}
