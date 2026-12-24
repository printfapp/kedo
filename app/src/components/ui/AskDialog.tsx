// Shows the question from lib/ask.ts (confirmBox / promptBox).
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAsk } from "@/lib/ask";
import { cn } from "@/lib/utils";

export function AskDialog() {
  const q = useAsk((s) => s.open);
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  useEffect(() => {
    const d = ref.current;
    if (q) setText(q.input ?? "");
    if (q && d && !d.open) d.showModal();
    if (!q && d?.open) d.close();
  }, [q]);
  return (
    <dialog
      ref={ref}
      aria-label={q?.message ?? "Question"}
      onClose={() => q?.resolve(null)}
      onKeyDown={(e) => e.stopPropagation()}
      className="m-auto w-[400px] max-w-[95vw] rounded-xl bg-panel p-0 text-[13px] text-ink shadow-[0_12px_40px_rgba(20,24,31,.18)] backdrop:bg-black/20"
    >
      {q && (
        <form
          className="flex flex-col gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            q.resolve(q.input !== undefined ? text : "yes");
          }}
        >
          <div className="text-[14px] leading-snug">{q.message}</div>
          {q.input !== undefined && (
            <Input aria-label={q.message} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => q.resolve(null)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              autoFocus={q.input === undefined}
              className={cn(q.danger && "bg-now hover:bg-now/90")}
            >
              {q.ok ?? "OK"}
            </Button>
          </div>
        </form>
      )}
    </dialog>
  );
}
