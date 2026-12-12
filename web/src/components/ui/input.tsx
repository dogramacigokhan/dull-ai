import * as React from "react"
import { cn } from "@/lib/utils"

// Restyled to the mock's .input (fill tone, no border, accent ring on focus) (W5). Shared by Textarea and
// NativeSelect (components/Field.tsx).
export const fieldControlClass =
  "w-full min-w-0 min-h-11 rounded-sm border-0 bg-fill px-3.5 py-[11px] text-body leading-[1.45] text-ink transition-[background,box-shadow] duration-(--dur-1) outline-none placeholder:text-ink-3 hover:bg-fill-2 focus:bg-transparent focus:shadow-[inset_0_0_0_1.5px_var(--accent),0_0_0_4px_var(--accent-soft)] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:shadow-[inset_0_0_0_1.5px_var(--red)]"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return <input type={type} data-slot="input" className={cn(fieldControlClass, className)} {...props} />
}

export { Input }
