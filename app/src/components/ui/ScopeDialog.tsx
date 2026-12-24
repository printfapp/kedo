// "This day / This and following / All days" — asked when a routine's day is
// edited, moved or deleted. Answers useScope().ask().
import { useEffect, useRef } from "react";
import { type Scope, useScope } from "@/lib/days";
import { Button } from "./button";

const CHOICES: { scope: Scope; label: string; hint: string }[] = [
  { scope: "day", label: "This day", hint: "Only this date." },
  { scope: "following", label: "This and following days", hint: "From this date on; earlier days stay as they are." },
  { scope: "all", label: "All days", hint: "The routine itself, and its upcoming days." },
];

export function ScopeDialog() {
  const open = useScope((u) => u.open);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // Focus the question, not a choice: the Enter that saved an edit must not also answer it.
      d.querySelector<HTMLElement>("[data-scope-title]")?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label="Which days"
      onCancel={(e) => {
        e.preventDefault();
        open?.resolve(null);
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className="m-auto w-[380px] max-w-[95vw] rounded-xl bg-panel p-0 text-[13px] text-ink shadow-[0_12px_40px_rgba(20,24,31,.18)] backdrop:bg-black/20"
    >
      {open && (
        <div className="flex flex-col gap-3 p-4">
          <div data-scope-title tabIndex={-1} className="text-[15px] font-semibold outline-none">
            {open.title}
          </div>
          <div className="flex flex-col gap-1.5">
            {CHOICES.map((c) => (
              <button
                key={c.scope}
                type="button"
                onClick={() => open.resolve(c.scope)}
                className="flex flex-col items-start rounded-md border border-line px-3 py-2 text-left hover:border-accent hover:bg-accent-soft"
              >
                <span className="font-semibold">
                  {open.verb} {c.label.toLowerCase()}
                </span>
                <span className="text-xs text-muted">{c.hint}</span>
              </button>
            ))}
          </div>
          <Button variant="ghost" className="self-end" onClick={() => open.resolve(null)}>
            Cancel
          </Button>
        </div>
      )}
    </dialog>
  );
}
