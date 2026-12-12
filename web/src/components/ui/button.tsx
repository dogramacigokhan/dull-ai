import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"

// Restyled to the mock's .btn / .icon-btn (pills; primary = neutral, accent only for the one key action).
const buttonVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-2 rounded-full border-0 font-[550] leading-none tracking-[-0.005em] whitespace-nowrap transition-[background,transform,box-shadow,color] duration-(--dur-1) select-none active:scale-[.97] disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default: "bg-fill text-ink hover:bg-fill-2",
        outline: "bg-fill text-ink hover:bg-fill-2",
        primary:
          "bg-primary text-on-primary shadow-(--btn-primary-shadow) hover:bg-[color-mix(in_oklab,var(--primary)_86%,var(--bg))]",
        accent:
          "bg-accent text-on-accent shadow-(--btn-accent-shadow) hover:bg-[color-mix(in_oklab,var(--accent)_88%,var(--on-accent))]",
        ghost: "bg-transparent text-ink-2 hover:bg-fill hover:text-ink",
        danger:
          "bg-[color-mix(in_oklab,var(--red)_13%,transparent)] text-red-ink hover:bg-[color-mix(in_oklab,var(--red)_20%,transparent)]",
      },
      size: {
        default: "min-h-10 px-4 text-[14px] [--icon:18px]",
        sm: "hit-44 min-h-8 gap-1.5 px-3 text-[13px] [--icon:16px]",
        lg: "min-h-12 px-[22px] text-[15px] [--icon:18px]",
        icon: "size-10 [--icon:20px]",
        "icon-sm": "hit-44 size-8 [--icon:17px]",
      },
      block: { true: "w-full" },
    },
    compoundVariants: [
      { size: ["icon", "icon-sm"], variant: "default", className: "bg-transparent text-ink-2 hover:bg-fill hover:text-ink" },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  block,
  asChild = false,
  type,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      type={asChild ? undefined : (type ?? "button")}
      className={cn(buttonVariants({ variant, size, block, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
