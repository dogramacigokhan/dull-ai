import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * The mock's .card: one level of containment — surface tone, large radius, soft elevation, no border.
 * flush = no padding (lists of rows inside).
 */
export function Card({ flush, className, ...props }: ComponentProps<"div"> & { flush?: boolean }) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-lg bg-surface shadow-md",
        flush ? "overflow-hidden" : "p-4 lg:p-5",
        className,
      )}
      {...props}
    />
  );
}
