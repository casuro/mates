import { cn } from "@/lib/utils";

export type BadgeTone = "quiet" | "blue" | "green" | "yellow" | "orange" | "red";

// The ink is the tone mixed with the theme's own, so it reads in both.
const TINT =
  "bg-[color-mix(in_srgb,var(--tone)_14%,transparent)] text-[color-mix(in_srgb,var(--tone)_50%,var(--color-casuro-dark))] dark:bg-[color-mix(in_srgb,var(--tone)_20%,transparent)]";

const TONE: Record<BadgeTone, string> = {
  quiet: "bg-casuro-dark/[0.07] text-casuro-dark/70 dark:bg-casuro-dark/10",
  blue: cn("[--tone:var(--color-casuro-blue)]", TINT),
  green: cn("[--tone:var(--color-casuro-green)]", TINT),
  yellow: cn("[--tone:var(--color-casuro-yellow)]", TINT),
  orange: cn("[--tone:var(--color-casuro-orange)]", TINT),
  red: cn("[--tone:var(--destructive)]", TINT),
};

/** How something stands, in a word or a few: a small tinted pill that never shrinks. */
export function StateBadge({ tone, children }: { tone: BadgeTone; children: React.ReactNode }) {
  return <span className={cn("inline-block h-[18px] shrink-0 rounded-[6px] px-1.5 text-[11px] leading-[18px] font-medium whitespace-nowrap", TONE[tone])}>{children}</span>;
}
