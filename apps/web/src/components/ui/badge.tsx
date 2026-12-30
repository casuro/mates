import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center justify-center rounded-full border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive transition-[color,box-shadow] overflow-hidden",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground [a&]:hover:bg-primary/90",
        secondary:
          "border-transparent bg-casuro-muted text-casuro-dark [a&]:hover:bg-secondary/90",
        destructive:
          "border-transparent bg-destructive text-white [a&]:hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/60",
        outline:
          "text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
        brandPrimary: "border-transparent bg-brand-primary/20",
        brandSecondary: "border-transparent bg-brand-secondary/20",
        brandAccent: "border-transparent bg-brand-accent/20",
        casuroBlue: "text-white bg-casuro-blue",
        casuroGreen: "text-white bg-casuro-green",
        casuroYellow: "text-casuro-dark bg-casuro-yellow",
        casuroCyan: "text-casuro-dark bg-casuro-cyan",
        casuroOrange: "text-white bg-casuro-orange",
        casuroBlueOutline: "border-casuro-blue text-casuro-blue",
        casuroGreenOutline: "border-casuro-green text-casuro-green",
        casuroYellowOutline: "border-casuro-yellow text-casuro-yellow",
        casuroCyanOutline: "border-casuro-cyan text-casuro-cyan",
        casuroOrangeOutline: "border-casuro-orange text-casuro-orange",
        casuroDarkOutline: "border-casuro-dark/20 text-casuro-dark",
        casuroDark: "bg-casuro-dark text-casuro-dark-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

function Badge({
  className,
  variant,
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "span";

  return (
    <Comp
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
