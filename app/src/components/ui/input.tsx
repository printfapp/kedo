import type * as React from "react";
import { cn } from "@/lib/utils";

export function Input({ className, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      className={cn(
        "h-9 w-full rounded-md border border-field bg-panel px-2.5 text-[13px] text-ink placeholder:text-muted focus:border-accent focus:outline-none focus:ring-3 focus:ring-accent-soft disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export function Label({ className, ...props }: React.ComponentProps<"label">) {
  // biome-ignore lint/a11y/noLabelWithoutControl: callers pass htmlFor or wrap the control
  return <label className={cn("text-[11px] font-medium text-muted", className)} {...props} />;
}
