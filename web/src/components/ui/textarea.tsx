import * as React from "react"
import { cn } from "@/lib/utils"
import { fieldControlClass } from "./input"

// Restyled to the mock's .textarea (W5): grows with its content, resizable, 88px minimum. At 45% of the visible
// screen (--vvh while a sheet or chat screen tracks it) it stops growing and scrolls inside, so long text never pushes
// the form or the caret off screen (phones, keyboard up).
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        fieldControlClass,
        "field-sizing-content min-h-[88px] max-h-[calc(var(--vvh,100dvh)*0.45)] resize-y",
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
