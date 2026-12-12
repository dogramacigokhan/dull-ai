"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { Switch as SwitchPrimitive } from "radix-ui"

// Restyled to the mock's .switch: 46×28 pill, accent when on, white thumb (W5).
function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer relative inline-flex h-7 w-[46px] shrink-0 cursor-pointer items-center rounded-full bg-fill-2 transition-[background] duration-(--dur-2) outline-none after:absolute after:-inset-x-1 after:-inset-y-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent data-checked:bg-accent data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-[22px] translate-x-[3px] rounded-full bg-(--thumb) shadow-(--thumb-shadow) transition-transform duration-(--dur-2) ease-(--ease) data-checked:translate-x-[21px]"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
