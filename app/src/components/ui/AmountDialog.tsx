// "How much?" (lib/amount.ts): when ticking Done on a task with a planned
// amount, and when stopping a timer that's logged as a tracker with a unit.
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAmountAsk } from "@/lib/amount";

export function AmountDialog() {
  const open = useAmountAsk((s) => s.open);
  const ref = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState("");
  useEffect(() => {
    const d = ref.current;
    if (open) setValue(open.prefill != null ? String(open.prefill) : "");
    if (open && d && !d.open) d.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  const unit = open?.unit ?? "";
  const n = Number(value.replace(",", "."));
  const ok = value.trim() !== "" && Number.isFinite(n);
  return (
    <dialog
      ref={ref}
      aria-label="How much?"
      onClose={() => open?.resolve(open.stop ? null : "cancel")}
      onKeyDown={(e) => e.stopPropagation()}
      className="m-auto w-[360px] max-w-[95vw] rounded-xl bg-panel p-0 text-[13px] text-ink shadow-[0_12px_40px_rgba(20,24,31,.18)] backdrop:bg-black/20"
    >
      {open && (
        <form
          className="flex flex-col gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ok) open.resolve(n);
          }}
        >
          <div className="text-[15px] font-semibold">{open.title}</div>
          <div className="flex items-center gap-2">
            <Input
              aria-label={`Amount (${unit})`}
              inputMode="decimal"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="w-28"
            />
            <span className="text-muted">
              {unit}
              {open.planned != null ? ` · planned ${open.planned} ${unit}` : ""}
            </span>
          </div>
          {open.stop ? (
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={!ok}>
                Save
              </Button>
              <Button type="button" variant="ghost" onClick={() => open.resolve(null)}>
                No amount
              </Button>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={!ok}>
                Done
              </Button>
              <Button type="button" variant="ghost" onClick={() => open.resolve(null)}>
                Done, no amount
              </Button>
              <div className="flex-1" />
              <Button type="button" variant="ghost" onClick={() => open.resolve("cancel")}>
                Cancel
              </Button>
            </div>
          )}
        </form>
      )}
    </dialog>
  );
}
