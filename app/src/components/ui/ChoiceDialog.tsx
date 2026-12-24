// Shows askChoice()'s question: a few choices and "Remember my choice".
import { useEffect, useRef, useState } from "react";
import { useChoice } from "@/lib/choice";
import { Button } from "./button";

export function ChoiceDialog() {
  const open = useChoice((u) => u.open);
  const ref = useRef<HTMLDialogElement>(null);
  const [remember, setRemember] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setRemember(false);
      d.showModal();
      // Focus the question: the key that started this must not also answer it.
      d.querySelector<HTMLElement>("[data-choice-title]")?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label={open?.title ?? "Choose"}
      onCancel={(e) => {
        e.preventDefault();
        open?.resolve(null);
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className="m-auto w-[420px] max-w-[95vw] rounded-xl bg-panel p-0 text-[13px] text-ink shadow-[0_12px_40px_rgba(20,24,31,.18)] backdrop:bg-black/20"
    >
      {open && (
        <div className="flex flex-col gap-3 p-4">
          <div data-choice-title tabIndex={-1} className="text-[15px] font-semibold outline-none">
            {open.title}
          </div>
          {open.text && <div className="text-muted">{open.text}</div>}
          <div className="flex flex-col gap-1.5">
            {open.options.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => open.resolve({ id: o.id, remember })}
                className="flex flex-col items-start rounded-md border border-line px-3 py-2 text-left hover:border-accent hover:bg-accent-soft"
              >
                <span className="font-semibold">{o.label}</span>
                <span className="text-xs text-muted">{o.hint}</span>
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Remember my choice
          </label>
          {remember && <div className="-mt-2 text-xs text-muted">{open.settingsHint}</div>}
          <Button variant="ghost" className="self-end" onClick={() => open.resolve(null)}>
            Cancel
          </Button>
        </div>
      )}
    </dialog>
  );
}
