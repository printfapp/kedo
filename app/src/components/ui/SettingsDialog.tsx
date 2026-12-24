// Settings (account menu › Settings…): Editing — the remembered answers to
// "delete a task others wait for" and "drop a task into a chain" —
// add-ons' sections, and, in the desktop app, the kedo command.
import { useEffect, useRef } from "react";
import { addons } from "@/lib/addons";
import { desktop } from "@/lib/desktop";
import { useMovable } from "@/lib/movable";
import { useUi } from "@/lib/store";
import { setTheme, useThemeChoice } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { CommandLineSection } from "./CommandLineSection";

function Choice<T extends string>(p: {
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="pb-1 text-xs text-muted">{p.label}</legend>
      <div className="flex flex-wrap gap-0.5 self-start rounded-md bg-chip p-0.5">
        {p.options.map((o) => (
          <button
            key={o.id}
            type="button"
            aria-pressed={p.value === o.id}
            onClick={() => p.onChange(o.id)}
            className={cn("rounded px-2 py-0.5 text-xs", p.value === o.id ? "bg-panel font-semibold" : "text-muted")}
          >
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function SettingsDialog() {
  const open = useUi((u) => u.settingsOpen);
  const deleteLinked = useUi((u) => u.deleteLinked);
  const chainOnDrop = useUi((u) => u.chainOnDrop);
  const theme = useThemeChoice();
  const ref = useRef<HTMLDialogElement>(null);
  const move = useMovable(ref, "settings");
  const close = () => useUi.getState().set({ settingsOpen: false });
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label="Settings"
      onClose={close}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.target === e.currentTarget && close()}
      className="m-auto w-[480px] max-w-[95vw] rounded-xl bg-panel p-0 text-[13px] text-ink shadow-[0_12px_40px_rgba(20,24,31,.18)] backdrop:bg-black/20"
    >
      {open && (
        <div className="flex flex-col gap-4 p-4">
          <div {...move} className="-mx-4 -mt-4 cursor-move px-4 pt-4 text-[15px] font-semibold select-none">
            Settings
          </div>
          <section aria-label="Appearance" className="flex flex-col gap-3">
            <div className="text-[11px] font-semibold tracking-wide text-muted uppercase">Appearance</div>
            <Choice
              label="Light or dark"
              value={theme}
              options={[
                { id: "system", label: "As the system" },
                { id: "light", label: "Light" },
                { id: "dark", label: "Dark" },
              ]}
              onChange={setTheme}
            />
          </section>
          <section aria-label="Editing" className="flex flex-col gap-3">
            <div className="text-[11px] font-semibold tracking-wide text-muted uppercase">Editing</div>
            <Choice
              label="Deleting a task other tasks wait for"
              value={deleteLinked}
              options={[
                { id: "ask", label: "Ask" },
                { id: "reconnect", label: "Reconnect them" },
                { id: "keep", label: "Keep their times" },
                { id: "plain", label: "Just delete" },
              ]}
              onChange={(v) => useUi.getState().set({ deleteLinked: v })}
            />
            <Choice
              label="Dropping a task between two linked tasks"
              value={chainOnDrop}
              options={[
                { id: "ask", label: "Ask" },
                { id: "insert", label: "Insert and link" },
                { id: "move", label: "Just move" },
              ]}
              onChange={(v) => useUi.getState().set({ chainOnDrop: v })}
            />
          </section>
          {(addons.settingsSections ?? []).map((S, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, set at start
            <S key={i} />
          ))}
          {desktop && <CommandLineSection />}
          <Button variant="ghost" className="self-end" onClick={close}>
            Close
          </Button>
        </div>
      )}
    </dialog>
  );
}
