import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold leading-5 transition-colors focus:outline-hidden focus:ring-2 focus:ring-ring focus:ring-offset-2",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-[var(--brand-600)] text-white",
        secondary:
          "border-[var(--line)] bg-[var(--bg-soft)] text-[var(--ink-2)]",
        destructive:
          "border-transparent bg-[var(--danger-solid)] text-[var(--on-solid)]",
        outline: "border-[var(--line-strong)] text-[var(--ink-2)]",
        success: "border-transparent bg-[var(--success-bg)] text-[var(--success-fg)]",
        warning: "border-transparent bg-[var(--warning-bg)] text-[var(--warning-fg)]",
        danger: "border-transparent bg-[var(--danger-bg)] text-[var(--danger-fg)]",
        info: "border-transparent bg-[var(--info-bg)] text-[var(--info-fg)]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  )
}

export { Badge, badgeVariants }
