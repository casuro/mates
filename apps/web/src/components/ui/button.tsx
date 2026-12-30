import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow hover:bg-primary/90",
        destructive:
          "bg-destructive text-destructive-foreground shadow-sm hover:bg-destructive/90",
        outline:
          "border border-input bg-background shadow-sm hover:bg-accent hover:text-accent-foreground",
        secondary:
          "bg-secondary text-secondary-foreground shadow-sm hover:bg-secondary/80",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
        // Brand Colors
        brandPrimary:
          "bg-brand-primary text-brand-primary-foreground shadow hover:bg-brand-primary/90 rounded-full",
        brandSecondary:
          "bg-brand-secondary text-brand-secondary-foreground shadow hover:bg-brand-secondary/90 rounded-full",
        brandAccent:
          "bg-brand-accent text-brand-accent-foreground shadow hover:bg-brand-accent/90 rounded-full",
        brandPrimaryOutline:
          "border border-brand-primary text-brand-primary hover:bg-brand-primary/90 hover:text-brand-primary-foreground rounded-full",
        brandSecondaryOutline:
          "border border-brand-secondary text-brand-secondary hover:bg-brand-secondary/90 hover:text-brand-secondary-foreground rounded-full",
        brandAccentOutline:
          "border border-brand-accent text-brand-accent hover:bg-brand-accent/90 hover:text-brand-accent-foreground rounded-full",
        casuroDark:
          "bg-casuro-dark text-casuro-dark-foreground hover:bg-casuro-dark/90 rounded-full",
        casuroDarkOutline:
          "border border-casuro-dark text-casuro-dark hover:bg-casuro-dark/90 hover:text-casuro-dark-foreground rounded-full",
        casuroYellow:
          "bg-casuro-yellow text-casuro-night hover:bg-casuro-yellow/90 rounded-full",
        casuroYellowOutline:
          "border border-casuro-yellow text-casuro-yellow hover:bg-casuro-yellow/90 hover:text-casuro-night rounded-full",
        casuroGreen:
          "bg-casuro-green text-white hover:bg-casuro-green/90 rounded-full",
        casuroGreenOutline:
          "border border-casuro-green text-casuro-green hover:bg-casuro-green/90 hover:text-casuro-dark rounded-full",
        casuroBlue:
          "bg-casuro-blue text-white hover:bg-casuro-blue/90 rounded-full",
        casuroBlueOutline:
          "border border-casuro-blue text-casuro-blue hover:bg-casuro-blue/90 hover:text-casuro-dark rounded-full",
        casuroOrange:
          "bg-casuro-orange text-white hover:bg-casuro-orange/90 rounded-full",
        casuroOrangeOutline:
          "border border-casuro-orange text-casuro-orange hover:bg-casuro-orange/90 hover:text-white rounded-full",
        casuroCyan:
          "bg-casuro-cyan text-casuro-dark hover:bg-casuro-cyan/90 rounded-full",
        casuroCyanOutline:
          "border border-casuro-cyan text-casuro-cyan hover:bg-casuro-cyan/90 hover:text-casuro-dark rounded-full",
      },
      size: {
        default: "h-9 px-4 py-2",
        sm: "h-8 rounded-md px-3 text-xs",
        lg: "h-10 rounded-md px-8",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
  VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
