import { useUi } from "@/lib/store";

/** The short message set with `toast()`; `className` places it. */
export function Toast({ className = "bottom-10" }: { className?: string } = {}) {
  const msg = useUi((u) => u.toast);
  const action = useUi((u) => u.toastAction);
  if (!msg) return null;
  return (
    <div
      role="status"
      className={`fixed ${className} left-1/2 z-50 -translate-x-1/2 rounded-lg bg-ink px-4 py-2 text-panel shadow-lg`}
    >
      {msg}
      {action && (
        <button
          type="button"
          className="ml-3 font-semibold text-accent-soft underline-offset-2 hover:underline"
          onClick={() => {
            useUi.getState().set({ toast: null, toastAction: null });
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
