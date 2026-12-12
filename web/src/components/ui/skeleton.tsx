import { cn } from "@/lib/utils"

// Mock .skel: a shimmering bar. Size it with h-* / w-* (default 12px tall, full width).
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden
      className={cn(
        "block h-3 w-full flex-none animate-skel rounded-[6px] bg-[linear-gradient(90deg,var(--fill)_0%,var(--fill-2)_50%,var(--fill)_100%)] bg-size-[200%_100%]",
        className
      )}
      {...props}
    />
  )
}

export { Skeleton }
